# Notes

A note is a line you add to a task, also while it runs, so its next runs follow it. Notes live in `tasks/<id>/notes.jsonl` in the state folder, one `{ time, by, text }` per line, oldest first. Every part that starts after a note gets all of the task's notes in its prompt; a part that resumes gets the ones it has not seen yet; and each run at work on the task gets the note at once through the live channel. Served by `tools/lib/api/notes.mjs`, with the file logic in `tools/lib/notes.mjs`.

Tasks come from the dispatcher, so on a fresh state folder, before its first task, both routes answer 404 `no such task`.

## GET /api/v2/tasks/<id>/notes

- **Request:** no body. `<id>` is a task id.
- **Answer:** 200 `{ "task": "<id>", "notes": [{ "time", "by", "text" }] }`, oldest first. `by` reads `main` for a note that named nobody.
- **Errors:** 404 `no such task` (also for an id that is not shaped like one). 401 without the token.
- **Access:** a read, see [access.md](access.md).

## POST /api/v2/tasks/<id>/notes

- **Request:** `{ "text": "<the note>", "by": "<optional name>" }`. `text` is required and trimmed, at most 20,000 characters. `by` is cut to 40 characters of letters, digits and the marks `_`, `.`, `@` and `-` (spaces become hyphens), and is `main` when left out.
- **Answer:** 200 `{ "ok": true, "note": { "time", "by", "text" }, "deliveredTo": [<run labels>] }`. `deliveredTo` names the runs at work on the task that got the note at once.
- **Errors:** 400 for a missing or too long `text`, a `by` that is not a string, or a body that is not JSON. 404 `no such task`. 409 when the task has finished (done, failed or cancelled): notes reach only tasks that have not. 405 for any other method.
- **Access:** a change, see [access.md](access.md).

```json
{ "text": "Keep the export button out of the settings page." }
```

```json
{ "ok": true, "note": { "time": "2026-01-15T10:40:00.000Z", "by": "main", "text": "Keep the export button out of the settings page." }, "deliveredTo": ["worker-1"] }
```

A note wins where it and the original request disagree, so write it like you mean it.
