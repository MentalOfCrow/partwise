# Notify

Partwise can ping you when something actually needs you, so you can stop refreshing the dashboard like it owes you money. One webhook, one local command, or both. It is off until you say otherwise, and by default it tells the outside world almost nothing: which event, which task, and that task's title. That's the whole payload.

## The four events

| Event | When it fires |
|---|---|
| `needs-you` | A part asks you a question, or a part passed its critic and waits for your yes to land. |
| `guard-hold` | The guard paused a part and waits for you to resume it or stop it. |
| `part-landed` | The merge queue landed a part on its target branch. |
| `task-done` | A task finished its run: done, failed or cancelled. |

The fine print, because there is always fine print:

- **`needs-you` and `guard-hold`** come from the Needs you list. They fire when the list gains an item, at the moment Partwise builds the list, and the list only gets built when something asks for it: the dashboard (every open page polls the counts every 5 seconds, and that builds it), a GET on `/api/v2/needs-you` or `/api/v2/counts`, or an answer posted to `/api/v2/needs-you/ack`. No dashboard open and nothing asking means no build, so no ping. There is no secret timer doing it for you. Keep a tab open, or have something hit `/api/v2/counts` every so often.
- **Once per opening.** A question that sits there for an hour pings once, not every 5 seconds. A question that gets answered and then asked again is a new opening, so it pings again. Fair.
- **`part-landed`** fires once, right after the merge queue writes the part's record as landed. A part already landed at that commit never pings again, however many landing passes walk past it.
- **`task-done`** fires once, when a task moves into done, failed or cancelled at the end of its run: when a fleet task's report is written, or when the last part of a direct or pair task settles (a fleet task that blew its budget ends there too). A task that stops early sends nothing: the planner gave up, the plan got refused, the budget ran out before there was a plan, nothing was left to run, or you hit cancel yourself. You were there for that last one anyway.

## Turn it on

The `notify` block lives in `config/partwise.local.json` (copy `config/partwise.example.json` to start). The config is read once when the server starts, so restart it after an edit.

```json
"notify": {
  "on": true,
  "webhook": "<your webhook address>",
  "command": [],
  "includeText": false,
  "events": ["needs-you", "part-landed", "task-done", "guard-hold"]
}
```

| Key | Default | What it does |
|---|---|---|
| `on` | `false` | Nothing goes anywhere unless this is exactly `true`. Not `"true"`, not `1`. `true`. |
| `webhook` | `""` | An http or https address. Each event goes there as a JSON POST. No user name or password in the address, and a redirect is never followed. |
| `command` | `[]` | A program and its arguments, as a list of strings. It runs with no shell. A plain string gets refused, because splitting it would need a shell. |
| `includeText` | `false` | `true` adds a `text` field to the payload (see below). |
| `events` | all four | Which events go out. Leave the key out for all four; names it does not know get dropped, and anything that is not a list sends nothing. |

Set both a webhook and a command and both get every event. A bad value turns that one field off and nothing else, so a typo costs you pings, not the server.

## The payload

Every event, by default:

```json
{ "event": "needs-you", "taskId": "<task id>", "title": "<task title>" }
```

The title is the first sentence of the task's text, cut at 80 characters. With `includeText` on, a `text` field joins the party:

| Event | `text` |
|---|---|
| `needs-you` | the item's line from the Needs you list: the question itself, or which part waits to land |
| `guard-hold` | the item's line: which part, and why the guard paused it |
| `part-landed` | `Part <n> landed on <target> (merge <short commit>)`, or `Part <n> landed on <target>, on its target already` when the branch brought nothing new |
| `task-done` | `The task ended done` (or `failed`, or `cancelled`) |

The text can carry whatever your tasks say, which is exactly why it stays home unless you opt in.

## Commands read stdin, never arguments

A command gets the payload as one JSON line on its standard input. Never in its arguments, never in its environment. The argument list is the one you wrote, word for word, and nothing from a task ever gets spliced into it. No shell runs it either, so quotes, `&&` and friends in a title are just characters.

Exit code 0 means delivered. Anything else counts as failed.

## Timeouts and failures

- Each target gets 5 seconds. A webhook that has not answered by then, or a command still running at 5 seconds, counts as failed, and the command gets stopped.
- A failure never blocks a run. The send is fire and forget: the landing, the Needs you answer and the task end all carry on without waiting for it. A dead receiver costs you a ping, not a run.
- Any 2xx answer counts as sent. Nothing retries: a missed ping stays missed, and the dashboard still has the truth.

## Restarts

The once-per-opening memory lives in the server process, not on disk. After a start, the first build of the Needs you list only takes note of what already waits and sends nothing, so a restart never spams you with the same pile again. The flip side: anything that started waiting while the server was down gets noted silently too, so give the dashboard one look after a restart.

`part-landed` and `task-done` need no memory. They fire on the change itself (the record turning landed, the move into an ended status), and a change only happens once.

## Recipes

Placeholders only: swap `<your webhook address>` and `<your topic>` for your own. Keep real webhook addresses out of anything you commit; most of them work like a password.

### OpenClaw (to reach Telegram)

If your gateway takes incoming webhooks, point Partwise at it and let the gateway do the relaying:

```json
"notify": { "on": true, "webhook": "<your webhook address>" }
```

Partwise only speaks the JSON above. Turning it into a chat message is the gateway's job; if yours wants another shape, use the relay below and reshape it there.

### Slack and Discord

Their incoming webhooks want their own JSON (`text` for Slack, `content` for Discord), so a raw Partwise POST gets bounced. Put a tiny relay in between. Save this as `notify-relay.mjs` wherever you like:

```js
// notify-relay.mjs: one Partwise event in on stdin, one chat message out
const [kind, address] = process.argv.slice(2);   // slack, discord or ntfy, then the address
let raw = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (d) => { raw += d; });
process.stdin.on('end', async () => {
  const e = JSON.parse(raw);
  const line = `${e.event}: ${e.title || 'a task'} (${e.taskId})`;
  const send = kind === 'ntfy'
    ? { body: line }
    : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(kind === 'discord' ? { content: line } : { text: line }) };
  const res = await fetch(address, { method: 'POST', ...send });
  process.exit(res.ok ? 0 : 1);
});
```

Then:

```json
"notify": { "on": true, "command": ["node", "<path to notify-relay.mjs>", "slack", "<your webhook address>"] }
```

Swap `slack` for `discord` and you are done. The address can sit in the argument list because it is your config, not the event; the event itself still only ever shows up on stdin. The relay has to finish inside the 5 seconds, which a single POST does with time to spare.

### ntfy

ntfy takes a plain POST and turns the body into the notification, so the webhook alone works:

```json
"notify": { "on": true, "webhook": "<your ntfy server>/<your topic>" }
```

The message is the raw JSON. Ugly, but honest. For a readable line, run the relay with `ntfy` as the kind and `<your ntfy server>/<your topic>` as the address.

## Checks

Two suites keep this honest: `node tests/notify/notify.mjs` covers the sender (settings, payload, stdin, timeouts), and `node tests/notify/events.mjs` covers the four places that call it, against a receiver on this machine and made-up tasks.
