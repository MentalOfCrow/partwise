# Threat model

Partwise is a local server with a dashboard. It splits a task into parts, gives each part to a headless Claude Code run, has a separate critic run judge the work, and lands what passed into your branch once you say yes. That is a lot of trust to hand a robot, so this page writes down what is worth protecting, where the trust lines run, what can go wrong at each one, and what the code in this tree does about it.

Every mitigation names the file that does it, so you can check. If this page and the code disagree, the code wins and this page has a bug: report it the way [SECURITY.md](../SECURITY.md) says.

## Assets

| Asset | Why it matters |
|---|---|
| Your repos and worktrees | Runs write code in worktrees, and the land step merges into your branches. |
| Credentials on this machine | Claude Code's own sign-in, plus whatever else lives here: git credentials, SSH keys, other tools' sign-ins, env files. |
| Spend | Every run draws on your Claude Code usage, or on your API key's money. |
| The state folder | `.partwise/` by default, and git ignores it: task text, run logs, critic verdicts, land records and events. |
| The control routes | The local server's API starts tasks, answers questions, approves landings and pauses everything. |

## Trust boundaries

1. **Browser to server.** The dashboard in your browser talks to the local server.
2. **Server to runs.** The server starts headless Claude Code runs.
3. **Runs to the machine.** A run reaches the file system, the shell and the network.
4. **Untrusted text into prompts.** Task text and repo content end up in what a run reads.
5. **Land step to test command.** Landing runs the repo's own test command.
6. **Notify hook to receiver.** An optional notify hook sends events to whatever receiver you set.
7. **Dependencies.** Code Partwise did not write.

## Threats, and what stands in the way

### 1. Browser to server

What can go wrong:

- Another machine on the network talks to the API.
- A page from some other site, open in your browser, sends requests to the local server, or points a domain it controls at your machine to read the answers.
- Another page frames the dashboard, or a cache keeps the page that carries the API token.

What stands in the way (`tools/hq.mjs`, `tools/lib/http-guard.mjs`):

- The server listens on 127.0.0.1 unless you start it with `--lan`. LAN mode refuses to start without a `PARTWISE_LAN_TOKEN` of 32 characters or more, and then every request from another machine has to carry it, and so does every request that reaches it through a proxy on this machine (one that sends `Forwarded`, `X-Forwarded-For`, `X-Real-IP` or `Via`).
- A request from this machine needs a Host header of `localhost` or `127.0.0.1` with the server's own port.
- Every `/api` request, and every read of the live data file, needs a token the server makes fresh at each start and puts only in its own page. When a request that changes state sends an Origin header, it has to be the server's own origin.
- A yes to a landing, a resume of a guard hold, and an approve or an answer on the reply route count only from outside every run: on Windows the server reads which process holds the other end of the request's loopback connection and refuses one in or below a recorded run tree. The token and the Origin header are no such proof, since a script on this machine can read the one and send the other. (`tools/lib/peer-proof.mjs`, `tools/lib/proctree.mjs`)
- That token travels in a custom header, which a page on another site cannot add without a preflight, and no answer anywhere in the server carries a header that lets another site read it.
- Tokens are compared in constant time.
- Every answer says: no framing, no content sniffing, no referrer, no caching.

### 2. Server to runs

What can go wrong:

- A run inherits sign-ins it has no business with, and uses them.
- A run loads tools nobody gave it: MCP servers, or the connectors that come with an account.
- A run starts with Claude Code's permission checks switched off.
- A task whose text starts with a slash command gets run as that command instead of as a task.
- A run prints a key, and the key lands in a log.
- A run leaves processes behind, or a stop by process id ends some other program that got the same id.

What stands in the way:

- Each run gets its own empty folder for other tools' config and credential locations. Their token variables are unset, so is every other inherited variable with a secret-looking name, and git gets no credential helper, no askpass, no SSH agent and no prompt: a fetch of public data works, and a push that needs credentials fails. A self-check runs before the CLI starts, a run that fails it never starts, and the folder goes when the run ends. (`tools/lib/run-env.mjs`)
- One sign-in per person: Claude Code's own sign-in passes through exactly as your environment has it. The runner never reads, copies or writes a sign-in file and injects no token. (`tools/lib/run-env.mjs`, `tools/lib/runner.mjs`)
- Every run starts with `--strict-mcp-config` and Partwise's own MCP list, which is empty in this tree, so it sees no MCP server and none of the account's connectors. (`tools/lib/mcp-strict.mjs`, `tools/lib/hq-mcp.json`)
- Every run starts in Claude Code's auto permission mode. The mode that skips permission checks needs a config opt-in plus a passing install check, and this version declares no opt-in key, so no run gets it. (`tools/lib/guard-installed.mjs`, `tools/lib/runner.mjs`)
- A prompt that starts with a slash command never starts a run. (`tools/lib/runner.mjs`)
- The CLI's own key shape is masked in every line the runner keeps, and each line of a run's log tail goes through the shared redactor before it is stored. (`tools/lib/runner.mjs`, `tools/lib/dispatch.mjs`, `tools/lib/redact.mjs`)
- On Windows, each run's process tree is recorded and ended when the attempt ends, and a stop by process id goes through only while a fresh read of the process table shows the same creation time and program. (`tools/lib/proctree.mjs`, `tools/lib/safe-kill.mjs`)

### 3. Runs to the machine

What can go wrong:

- A command-line tool a run starts picks up a sign-in that is not Claude Code's own.
- A run pushes or publishes with your git credentials.
- A run reaches services through tools or connectors nobody gave it.

What stands in the way:

- The run environment from boundary 2: other tools look for their sign-ins in an empty folder, their tokens are gone, and git has nothing to push with.
- No MCP servers and no connectors.
- Claude Code's own permission checks stay on in every run.
- The run prompt states the house rules: work in the part's own worktree, commit on the part's branch, never push, touch only the part's files, no recursive deletes. (`tools/lib/strategy/run-prompt.mjs`) A prompt is a request, not a wall. The items above are the walls.

### 4. Untrusted text into prompts

What can go wrong:

- Task text or repo content carries instructions aimed at the model (prompt injection).
- Task text gets evaluated as code on its way in: a template engine, a shell string, an eval.

What stands in the way:

- Prompts are built from plain strings. Task text, titles, briefs and replies are joined in as data, never evaluated, never run through a template engine or a shell. (`tools/lib/strategy/run-prompt.mjs`)
- The prompt reaches the CLI on standard input, and the system text as one argument, with no shell in between. (`tools/lib/runner.mjs`)
- A slash command at the start of a prompt stops the run before it starts.
- A separate critic run judges each part, and nothing lands without a PASS pinned to the exact commit it judged plus your yes. (`tools/lib/critic-verdict.mjs`, `tools/lib/verdict-trust.mjs`, `tools/lib/land.mjs`)

### 5. Land step to test command

What can go wrong:

- A change lands that nobody approved, or a newer commit lands on an old PASS.
- A held part's commits ride into the target inside another part's branch.
- The land step moves your branch under you, throws away your local changes, or pushes.
- The test command runs code from the branch being landed.

What stands in the way (`tools/lib/land.mjs`):

- The critic's PASS counts only for the full commit id it judged. A moved head, or a yes that names another commit, lands nothing until a new PASS and a new yes name the new head. (`tools/lib/verdict-trust.mjs`, `tools/lib/critic-verdict.mjs`)
- Your yes for that same commit is needed too, unless you switch auto-land on in your config. It is off by default.
- Never inside another part: the commits a branch brings may hold no unlanded commit of another part, unless that part is cleared to land at its own head.
- With `land.authors` set, every commit needs a listed author and committer. (`tools/lib/commit-identity.mjs`)
- Every landing is a trial first: a `--no-ff` merge in a lander worktree detached at the target's tip, then the test command there under a time limit (20 minutes by default). On a time out, only the child it started, and what that child started, gets stopped. Before each reset the lander worktree unlinks every junction and symlink inside it without following them. (`tools/lib/lander-worktree.mjs`)
- The target moves by compare-and-swap, only while it still points at the tip the trial started from. A target branch checked out somewhere only fast-forwards, and only while that checkout has no uncommitted changes to tracked files.
- No network git command, no network call and no forced ref: the land step never pushes.
- No task text, title or branch name goes into a shell string. The only shell string is a test command you configured yourself, and `npm test` runs from an argument list.

### 6. Notify hook to receiver

What can go wrong:

- Task text leaves the machine for a receiver you do not control.
- A task title gets spliced into a command line.
- A slow or dead receiver holds up the work.
- The webhook address, which often works like a password, ends up in a commit or a log.

What stands in the way (`tools/lib/notify.mjs`):

- It is off unless the config says exactly `true`.
- The default payload is the event, the task id and the title. Task text goes out only when you set `includeText` to `true`.
- A command is a list of arguments run with no shell, and a plain string is refused. The payload goes to its standard input, never into its arguments or its environment.
- A webhook must be http or https with no user name or password in it. A redirect is never followed, and no credentials are sent.
- Each target gets 5 seconds, a send never blocks a run, and a command that runs over is stopped through its own child handle.
- Log lines name the event and the target, never the payload or the address. Your settings live in your own copy of `config/partwise.example.json`, and `.gitignore` keeps that copy out of git.

### 7. Dependencies

What can go wrong:

- A dependency changes under you: a version range picks up a new release, good or bad.
- A package brings code nobody here read.

What stands in the way:

- Everything under `tools/` imports Node built-ins only. The npm packages Partwise uses are the dashboard's, declared in `dashboard/app-src/package.json`.
- That file pins exact versions and its lockfile, `dashboard/app-src/package-lock.json`, stays in step: `tests/hygiene/deps-pinned.mjs` fails on a range, a missing lockfile or a lockfile that disagrees.

## Mitigations by file

| Path | What it stops | How |
|---|---|---|
| `tools/lib/http-guard.mjs` | Other machines and other sites using the API | Loopback bind unless LAN mode, LAN mode only with a token of 32 characters or more (asked of proxied requests from this machine too), a Host check, a per-start token on every `/api` request, an Origin check on changes, constant-time compares, no cross-origin read headers, and no-frame, no-sniff, no-referrer, no-store answers |
| `tools/hq.mjs` | A server listening wider than you asked; other local accounts reading its token | `serve` takes its bind address from the http guard and exits before it touches anything when LAN mode has no valid token; it makes `runtime/` with mode 0700 and writes each token file with mode 0600 |
| `tools/lib/run-env.mjs` | Runs using sign-ins that are not theirs | Other tools' config and credential locations point into an empty folder per run, their token variables and secret-looking variables are unset, git has no credential helper, askpass, SSH agent or prompt, and a failed self-check starts nothing; Claude Code's own sign-in passes through untouched |
| `tools/lib/runner.mjs` | Permission checks switched off, slash-command prompts, keys in run logs | The auto permission mode for every run unless `tools/lib/guard-installed.mjs` says otherwise, slash-command prompts refused, the prompt on standard input with no shell, the CLI's key shape masked in every line it keeps |
| `tools/lib/guard-installed.mjs` | Runs in the mode that skips permission checks | That mode needs a config opt-in and a passing install check (the rendered run settings hold the guard hook, it loads, and a harmless probe call gets through). This version declares no opt-in key, so the answer is always the auto mode |
| `tools/lib/mcp-strict.mjs`, `tools/lib/hq-mcp.json` | MCP servers and account connectors in runs | `--strict-mcp-config` with Partwise's own list, empty in this tree |
| `tools/lib/strategy/run-prompt.mjs` | Task text evaluated as code | Prompts built from plain strings, never evaluated, templated or passed through a shell |
| `tools/lib/redact.mjs` | Secrets kept in logs | Masks well-known key shapes, credential assignments and the values of secret-named environment variables before text is kept: run log tails, the server log, run summaries and say lines |
| `tools/lib/proctree.mjs` | Processes a run leaves behind | On Windows, records each run's process tree and ends it when the attempt ends |
| `tools/lib/safe-kill.mjs` | A stop that ends a stranger who reused a process id | Kills a recorded process only while a fresh read shows the same creation time and program |
| `tools/lib/usage.mjs` | New runs piling into a usage limit | Reads limits only from what the CLI prints (stream limit events, limit messages, the status line's JSON), never a web page or a credential file, and holds new starts until the reset the CLI reported, or 15 minutes when it reported none |
| `tools/lib/slots.mjs`, `tools/lib/sched/caps.mjs`, `tools/lib/resources.mjs`, `tools/lib/disk-floor.mjs` | Too many runs, a full disk, a machine out of memory | Before a work run starts: the limit hold, the memory gate, the disk floor (15 GB by default), then a free run slot (5 by default, 1 to 16); a reading that cannot be taken refuses the start |
| `tools/lib/budget.mjs` | A task that keeps spending past its token budget | A task past its budget starts no new parts, the running ones finish, and one flag and one event say so |
| `tools/lib/pause.mjs`, `tools/lib/api/pause.mjs` | Everything, right now | A pause (it wants a typed confirm) stops every run the dispatcher holds, and while paused the dispatcher starts nothing |
| `tools/lib/land.mjs` | Unapproved or stale landings, held work riding along, a branch moved under you, pushes | A PASS at the exact head, your yes or your auto-land opt-in, never inside another part, a trial merge and the test command first, compare-and-swap moves, no network |
| `tools/lib/verdict-trust.mjs`, `tools/lib/critic-verdict.mjs` | A PASS for one commit landing another | The PASS counts only for the full commit id it judged, and a REVISE that raises a security, guard or weakened-test concern is never turned into a PASS |
| `tools/lib/lander-worktree.mjs` | A trial reset that deletes through a link | Unlinks every junction and symlink below the lander without following it |
| `tools/lib/commit-identity.mjs` | Commits from authors you did not expect | With `land.authors` set, every commit needs a listed author and committer |
| `tools/lib/notify.mjs` | Leaks and command injection through the notify hook | Off by default, a minimal payload, no shell, the payload on standard input only, no redirects or credentials, 5 seconds per target |
| `.gitignore` | Secrets and state in your commits | Ignores the state folder, env files, your local config, `node_modules/`, worktrees, build output and logs |
| `config/partwise.example.json` | Real values in the shipped config | Made-up values only, and `tests/server/config-example.mjs` fails on anything shaped like a key, an email, a path or an IP |
| `dashboard/app-src/package.json` | Dependency drift | Exact versions with the lockfile in step, checked by `tests/hygiene/deps-pinned.mjs` |

## Residual risks

- **Partwise is not a sandbox.** A run acts with your OS account's rights. Partwise narrows what a run inherits and keeps Claude Code's permission checks on, so run it where an agent acting as you is acceptable.
- **Prompt injection is a model problem, not a parser problem.** Text is data to Partwise and still text to the model. The critic and your yes stand between a steered run and your branch; they are checks, not guarantees.
- **Your yes is checked by process on Windows only.** Run trees are recorded on Windows alone, so elsewhere a script a run writes can read the page's token, send the server's Origin and say yes for you. On Windows, a process a run starts outside its own tree (through the task scheduler or a management service) is not caught either. The path fence refuses the common launchers for that (`schtasks /create` and `/change`, `at`, `Register-ScheduledTask` and `Set-ScheduledTask`, `wmic process call create`, and Win32_Process's Create method through CIM or WMI), but a launcher it does not know still gets out.
- **The path fence reads literal paths only.** It judges each path a call names as written, absolute or climbing with `..`, so a path joined at run time (from variables, parts or command output) is not seen.
- **Landing runs code.** The land step runs the branch's own test command as you, on your machine. It runs only after a PASS at that commit and your yes, or your auto-land opt-in, but it runs.
- **LAN mode is plain HTTP.** The token crosses the network in clear text. Keep it to a network you trust, or put TLS in front. A TLS proxy on the same machine reaches the server over loopback, so it has to send `X-Forwarded-For` (or `Forwarded`, `X-Real-IP` or `Via`): then every client behind it needs the LAN token. Caddy and Apache send `X-Forwarded-For` by default; nginx sends none of them until you add `proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;`. A proxy that sends none of them looks like a client on this machine and passes with no LAN token.
- **The state folder is plain files under your account.** Redaction masks the shapes it knows, not every secret anyone can invent, so keep secrets out of task text.
- **A shared host has other users.** On Linux or macOS, `serve` makes `runtime/` readable by you alone (mode 0700) and writes each server token file with mode 0600, so another local user can neither list nor read them. On Windows the modes do nothing: the folder keeps the permissions it inherits, which are yours alone inside your user profile but may let other local users read it elsewhere (a folder at a drive's root, say), so on a shared Windows machine keep the clone inside your profile. Anyone with admin or root rights still reads it, and so does anything that runs as you.
- **A budget is checked between parts.** A running part finishes, so a task can end above its budget by what its running parts use.
- **Limit holds trust the CLI's own signals.** When the CLI reports no reset time, the hold waits a fixed 15 minutes.
- **Pins make a dependency change visible.** They do not make a package trustworthy.
- **`includeText` sends task text out.** With it on, task text leaves the machine for whatever receiver you set.
- **A hostile agent needs walls from the machine.** If your threat model is a hostile agent rather than a careless one, run Partwise inside a VM or a container that holds only the repos and the one sign-in it needs, so the walls come from the machine and not from a hook.

## Out of scope

- Claude Code itself: its sign-in, its permission modes, its model and its own network traffic.
- Your machine and accounts: the operating system, other software and users, anything already running as you, and anyone at your keyboard.
- Whatever receiver you point the notify hook at.
- The code in the repos you point Partwise at, and what their test commands do.
- Where your code goes after it lands. The land step never pushes, so remotes, hosting and CI stay yours.

Found something? [SECURITY.md](../SECURITY.md) says how to report it privately.
