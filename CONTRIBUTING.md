# Contributing to Partwise

Partwise splits a task into parts, runs each part as a headless Claude Code session in its own git worktree, has a separate critic judge the work, and lands what passed only after you say yes, all on your own machine.

Want to help? Respect. Here is how to get a PR merged instead of sent back with notes.

## Ground rules

Every rule here maps to code in this tree. They are load-bearing, not decorative.

- **Local only.** No telemetry, no update check, no remote fetch, no remote font or script. The one thing allowed to call out is the optional notify hook: a webhook or a local command the user sets up, off by default ([docs/NOTIFY.md](docs/NOTIFY.md), `tools/lib/notify.mjs`). A PR that adds a remote call does not land, however good the vibes.
- **The guard stays on and fails closed.** The guard hook sits in front of every tool call of a run Partwise starts. Bad input, a crash or a timeout means the call is denied (`tools/hooks/pretooluse-guard.mjs`, tested in `tests/guard/guard-hook.mjs`). No off switch, no allow-on-error path, no special case for your favorite command.
- **One sign-in per person.** A run uses the user's own Claude Code sign-in exactly as their environment has it. Partwise never reads, copies or writes a sign-in file, and never injects a token (`tools/lib/run-env.mjs`, `tests/core/run-env.mjs`).
- **Made-up names only.** Fixtures, tests, examples and screenshots use invented names like Project A, worker-1 and host-1. Every fixture is built by `tests/fixtures/generate.mjs` from made-up values, so change the builder, not the JSON, then rerun its check.
- **Exact pins for the dashboard.** `dashboard/app-src/package.json` pins exact versions and its lockfile stays in step. `tests/hygiene/deps-pinned.mjs` fails on a version range, so a stray caret gets caught.
- **Streamer mode for screenshots.** The dashboard's top bar has a streamer mode switch, off by default, that shows labels in place of names, emails and paths (`dashboard/lib/streamer.js`, `dashboard/app-src/src/lib/streamer-dom.ts`). Flip it on before you screenshot anything for an issue or a PR.
- **Nothing real in public.** Never paste tokens, keys, email addresses, real paths or hostnames into an issue, a log, a fixture, a test or a screenshot. A placeholder like `<your folder>` makes the point just as well.

## Run the checks

No install step: everything below runs with Node and git, from the repo root.

```sh
node tests/hygiene/doc-claims.mjs
node tests/hygiene/doc-claims.mjs --self-test
node tests/hygiene/deps-pinned.mjs
node tests/fixtures/generate.mjs --check
```

doc-claims reads every doc and fails when one names a repo path that does not exist, holds an email address or a banned phrase, or uses the vendor word other than as Claude Code in plain text. Changed a doc? Run it.

Each test file also runs on its own, says what it checked and exits non-zero when something fails:

```sh
node tests/core/run-prompt.mjs
node tests/land/held-part.mjs
node tests/ui/ui-routes.mjs
```

Tests live in area folders under `tests/`: core, sched, guard, land, server, ui, notify, smoke, hygiene, fixtures and lib. `npm test` runs every area, one file at a time (`tests/lib/run-all.mjs`); while you work, run the areas you touched, plus doc-claims. The tests that need a CLI run use a stand-in instead of the real CLI, usually the mock in `tools/lib/mock-claude.mjs`: it spends nothing and needs no sign-in.

## Pull requests

- **Keep it small.** One idea per PR. A PR that renames half the tree and also fixes a bug gets a long, slow stare.
- **Say what and why.** The template asks. Answer it like a human.
- **Show your checks.** List the commands you ran and the last line each one printed.
- **Add a changelog line** under the unreleased version in `CHANGELOG.md`.
- **Touching a wall? Say so up top.** The guard (`tools/lib/guard.mjs`, `tools/hooks/`), the land step (`tools/lib/land.mjs`), the runner (`tools/lib/runner.mjs`) and the server's http guard (`tools/lib/http-guard.mjs`) keep runs in their lane. Changes there get a slower, meaner review, on purpose.
- **Tests do not get weaker.** If your change needs an assertion removed or loosened, say why in the PR, or expect a no.

## Security

Found a hole? Do not open a public issue. Report it privately, the way [SECURITY.md](SECURITY.md) says. [docs/THREAT_MODEL.md](docs/THREAT_MODEL.md) covers what Partwise protects and how.

## License

Partwise is licensed under AGPL-3.0-only ([LICENSE](LICENSE)). Anything you submit for inclusion is accepted under AGPL-3.0-only as well (inbound equals outbound), with no extra conditions and no contributor license agreement (CLA) to sign.
