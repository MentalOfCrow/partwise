# Needs you

What only you can answer, and how you answer it. Three kinds of item and nothing else:

- **question**: a part stopped to ask you something, or a tool call it needed was blocked;
- **guard-hold**: the guard paused a part, and it waits for you to resume or stop it;
- **land-approval**: a part passed its critic at a commit, and that commit waits for your yes to land.

The items are read from the part files in the state folder by `tools/lib/api/needs-you.mjs`, so there is one list, yours, and every item counts. When the list gains an item, the optional notify hook can tell you ([NOTIFY.md](../NOTIFY.md)).

## GET /api/v2/needs-you

- **Request:** no body. Query: `lean=1` for the short form below.
- **Answer:** 200. The list is cached for up to two seconds, and rebuilt at once after an answer.

| Key | What it holds |
|---|---|
| `generatedAt`, `ageMs` | When the list was built, and how old it is now. |
| `count`, `order` | How many items, and their ids in order: questions first, then guard holds, then land approvals, each oldest first. |
| `items` | The items in that order (below). |
| `left` | Items that left the list in the last ten minutes: `{ id, kind, reason, by, at }`. |
| `empty` | One plain line per kind for an empty list (`all`, `questions`, `guardHolds`, `landApprovals`), `null` where the list has items. |
| `needsYou` | The same items by kind: `questions`, `guardHolds`, `landApprovals`, and `forMain`, which is always empty. |

With `lean=1` the answer keeps only `generatedAt`, `ageMs`, `count`, `order` and `left`.

Every item has `id`, `kind`, `task`, `part`, `title`, `line` (one plain sentence about it), `since`, `actions` (what you can answer), `project`, plus a few fields the Inbox page reads (`seat`, `at`, `source`, `by`, `origin`, `details`). Then, by kind:

| Kind | Id | Its own fields | Actions |
|---|---|---|---|
| `question` | `<task>/<n>` | `question`, `options`, `blocked` (`{ action, reason }` per blocked call) | `answer`, plus `approve` and `deny` for a blocked call |
| `guard-hold` | `hold:<task>/<n>` | `rule`, `reason` | `resume`, `stop` |
| `land-approval` | `land:<task>/<n>@<first 12 characters of the commit>` | `commit`, `verdict` (always `PASS`), `branch`, `target` | `yes`, `no` |

- **Errors:** 405 for any method but GET. 401 without the token.
- **Access:** a read, see [access.md](access.md).

A guard hold, with made-up values (some item fields and the `needsYou` lists left out for length):

```json
{
  "generatedAt": "2026-01-15T10:20:00.000Z",
  "ageMs": 140,
  "count": 1,
  "order": ["hold:20260115-0930-a1b2/2"],
  "left": [],
  "items": [{
    "id": "hold:20260115-0930-a1b2/2",
    "kind": "guard-hold",
    "task": "20260115-0930-a1b2",
    "part": 2,
    "title": "Write the export tests",
    "since": "2026-01-15T10:18:00.000Z",
    "actions": ["resume", "stop"],
    "rule": "billing:word-billing",
    "reason": "<a page> is a billing, usage, plan or payment page (word-billing).",
    "project": "project-a"
  }],
  "empty": { "all": null, "questions": "<a plain line>", "guardHolds": null, "landApprovals": "<a plain line>" }
}
```

## POST /api/v2/needs-you/ack

Your answer to a guard hold or a land approval.

- **Request:** `{ "id": "<item id>", "decision": "<see below>", "commit": "<full sha>", "text": "<optional note>" }`
  - a guard hold takes `resume` or `stop`;
  - a land approval takes `yes` or `no`, plus `commit`: the full commit the card showed (40 or 64 hex characters), which has to start with the 12 characters in the id;
  - `text` is optional, one line of at most 2,000 characters;
  - leave `by` out. A `yes` or a `resume` counts only when it comes from you, which is what a missing `by` means; only when the request carries an Origin header (a browser sends one, and so can a script, so it proves no page); and, on Windows, only when the process that sent it is outside every Partwise run and everything a run started (`tools/lib/peer-proof.mjs`). Anything else gets 403 and changes nothing.
- **Answer:** 200 `{ "ok": true, "answer": { "id", "kind", "decision", "by", "origin", "at", ... }, "count": <items left> }`. A land approval's answer adds `commit` and `approval` (the record in `runtime/land-approvals.json`); a guard hold's adds the part's new `status`.
- **Errors:**
  - 400: no `id`, a `decision` the kind does not take, a missing or wrong `commit`, a `text` that is too long, or a body that is not JSON.
  - 400 for a question too: questions are answered through the dispatcher's reply route, `POST /api/tasks/<id>/reply` (see [README.md](README.md)).
  - 403: a `yes` or `resume` that is not yours, or has no Origin header.
  - 404: an id no item can have, or a land approval whose part does not wait to land.
  - 409: the commit moved since the card showed it, the part was cancelled, that commit was answered already, or the held part is no longer paused or its task ended.
  - 405 for any method but POST.
- **Access:** a change, see [access.md](access.md).

A `yes` lands nothing by itself. The land step still needs the critic's PASS on that exact commit, and runs its trial merge and tests first ([ARCHITECTURE.md](../ARCHITECTURE.md)).
