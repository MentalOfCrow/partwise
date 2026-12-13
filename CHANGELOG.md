# Changelog

Every change that matters to someone running Partwise lands here, newest first. Loosely Keep a Changelog style, with semantic versioning.

## [Unreleased]

### Changed

- The fixture check now shows the first differing line with short previews of the built and on-disk text.

## [0.1.0]

The first public cut. The hard parts work for real.

### Added

- **The server and the dashboard.** A local server and a dashboard with Overview, Tasks, Needs you, Health and Modes pages (`dashboard/lib/routes.js`).
- **Safe server defaults.** Loopback only, unless you start it in LAN mode, which refuses to start without its token. A Host check, a fresh token per start on every API request, an Origin check on changes, and no-frame, no-sniff, no-referrer, no-store answers (`tools/lib/http-guard.mjs`, `tests/server/safe-defaults.mjs`).
- **A worktree per part.** A task splits into parts, and every part that changes code works in its own git worktree on its own branch, so parts never fight over a checkout (`tools/lib/dispatch.mjs`, `tools/lib/worktree-pool.mjs`).
- **One sign-in per person.** Runs use your own Claude Code sign-in untouched. Other tools' credential locations point at an empty folder per run, their token variables are unset, git gets no credential helper, and no MCP server or account connector loads (`tools/lib/run-env.mjs`, `tools/lib/runner.mjs`, `tools/lib/mcp-strict.mjs`).
- **The fail-closed guard.** A hook in front of every tool call of a run Partwise starts. Bad input, a crash or a timeout denies the call, and the billing-page check runs first and still holds when the rest of the guard fails to load. Generic lists ship on by default (billing and payment pages, money and outward commands, secret shapes), with an optional git-ignored local overlay for your own rules. A path fence keeps writes inside the run's worktree and its outputs folder, away from Partwise's controls, and a secrets shield blocks reads of credential files, keychains, SSH keys and env files (`tools/hooks/pretooluse-guard.mjs`, `tools/lib/guard.mjs`, `tools/lib/guard-lists.mjs`, `config/guard-lists.json`, `tools/lib/guard-paths.mjs`, `tools/lib/guard-secrets.mjs`, `tests/guard/`).
- **The critic gate.** A separate critic run judges every part: PASS, REVISE or FAIL. The critic is sized to the diff, a part has to show its test run before any critic looks, a revise limit ends the endless rounds, and a PASS counts only for the exact commit it judged (`tools/lib/critic-class.mjs`, `tools/lib/critic-verdict.mjs`, `tools/lib/verdict-trust.mjs`, `tools/lib/revise-limit.mjs`, `docs/CRITIC.md`).
- **Land after approval.** A part lands only with a PASS at its exact head plus your yes; auto-land is opt-in and off by default. Every landing is a trial merge plus the repo's test command first, then a local no-ff merge that moves the target only while it still points where the trial started. A held part's commits never land inside another part's branch, and the land step never pushes (`tools/lib/land.mjs`, `tools/lib/lander-worktree.mjs`, `tools/lib/commit-identity.mjs`, `tests/land/`).
- **The slot scheduler.** Run slots under one sign-in, behind a memory gate and a disk floor. A reading it cannot take refuses the start instead of guessing (`tools/lib/slots.mjs`, `tools/lib/resources.mjs`, `tools/lib/disk-floor.mjs`, `tools/lib/sched/`).
- **Limit holds from the CLI's own signals.** Limit readings come only from what the CLI prints: stream limit events, its limit message and the status line's rate limits. New starts wait for the reset the CLI reported. No usage page, no network, no credential file (`tools/lib/usage.mjs`, `tools/statusline.mjs`).
- **Spend cap and stop.** A per-task token budget, daily token and dollar caps priced from a table you fill in, and a pause that stops every run the dispatcher holds (`tools/lib/budget.mjs`, `tools/lib/pause.mjs`).
- **Modes.** Day, night and away, switched on your machine's local clock (`tools/lib/modes.mjs`).
- **Needs you.** One inbox for questions, land approvals and guard holds (`tools/lib/needs-you.mjs`, `tools/lib/api/needs-you.mjs`).
- **The notify hook.** Optional and off by default: a webhook, a local command, or both, on needs-you, guard-hold, part-landed and task-done. The default payload is the event, the task id and the title, and a command gets it on standard input, never in its arguments (`tools/lib/notify.mjs`, `docs/NOTIFY.md`).
- **Streamer mode.** A top-bar switch, off by default, that shows labels in place of names, emails and paths across the dashboard (`dashboard/lib/streamer.js`, `dashboard/app-src/src/lib/streamer-dom.ts`, `tests/ui/streamer-mode.mjs`).
- **Run hygiene.** Known key shapes and secret-named variables are masked before text is kept. On Windows, each run's process tree is recorded and ended with the run, and a stop by process id first checks that it is still the same process (`tools/lib/redact.mjs`, `tools/lib/proctree.mjs`, `tools/lib/safe-kill.mjs`).
- **Safe cleanup.** `tools/worktree-clean.mjs` and `tools/scratch-clean.mjs` remove a worktree or a scratch folder without deleting through a junction or symlink, and do a dry run unless told to apply.
- **The mock CLI.** A stand-in for the real CLI in tests, which spends nothing (`tools/lib/mock-claude.mjs`).
- **Tests and fixtures.** Tests in area folders under `tests/`, and a generator that builds every fixture from made-up values, with a byte-for-byte check (`tests/fixtures/generate.mjs`).
- **Doc and dependency checks.** `tests/hygiene/doc-claims.mjs` keeps the docs honest about paths, addresses and phrasing, and `tests/hygiene/deps-pinned.mjs` keeps the dashboard's versions exact.
- **Config.** `config/partwise.example.json`, made-up values only and checked by `tests/server/config-example.mjs`. Your own copy stays out of git (`.gitignore`).
- **Docs.** `SECURITY.md` (private reports through GitHub), `docs/THREAT_MODEL.md`, `docs/CRITIC.md` and `docs/NOTIFY.md`.
- **License.** AGPL-3.0-only (`LICENSE`), plus `THIRD_PARTY_NOTICES.md` for the packages in the dashboard bundle.
- A partwise command with init, doctor (checks Node, git and the Claude Code version, and reads no credentials), start, stop (ends only what it started), pause, resume, task and reserve.
- One npm test run that covers every test folder.
- A setup prompt you paste into your own coding agent: it installs and configures Partwise, asks before it edits settings and never touches tokens.
- Trimmed API docs and an architecture page with a diagram.
- A README with a quick start and dashboard screenshots, plus terms notes: one sign-in per person, and unattended work on your own API key.
- A no-remote check (`tests/hygiene/no-remote.mjs`): a static test that fails on telemetry, an update check or a remote fetch anywhere in the shipped code. Only the notify hook you set up may call out.
- An image metadata check: no text, time, EXIF, XMP or comment data in any shipped image.
- **The demo.** `node tools/demo/demo.mjs` seeds a throwaway folder with made-up tasks in made-up projects and serves the dashboard on it with dispatch off and the mock CLI, so nothing runs; `--scene` steps through seven flows (split, verdict, land, pause, modes, needs-you, cli) and two Overview states (a usage limit hold, a pause state that cannot be read). It writes only inside that folder, apart from the dashboard build a fresh clone's first start makes (`tools/demo/`, `docs/DEMO.md`, `tests/server/demo-data.mjs`).
- **Every feature, one line each.** `docs/FEATURES.md` lists every feature, grouped as the README groups them, with the file behind it and a screenshot where the dashboard shows it. The README screenshots are now synthetic, taken from the demo (`docs/images/SHOTS.md`).
