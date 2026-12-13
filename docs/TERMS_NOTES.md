# Terms notes

Where Partwise ends and your provider's terms begin, in plain words. Each note names the file that backs it, so you can check the code instead of trusting a doc (this one too). These notes are not legal advice. The short version lives in the [README](../README.md#limits-and-terms).

## What it runs

- **Runs Claude Code.** Partwise starts the Claude Code CLI you install and sign in to yourself, unmodified: one headless run per part, with its output streamed to disk (`tools/lib/runner.mjs`). It runs no other agent CLI.
- **No middleman.** No hosted service sits between you and Claude Code. No telemetry, no update check: Partwise's own code makes one call out, the notify webhook you set yourself, and the only other things it starts that reach the network are the Claude Code runs and the dashboard build's `npm ci` (`tests/hygiene/no-remote.mjs` checks the shipped code, and [ARCHITECTURE.md](ARCHITECTURE.md) has the full picture).

## Your sign-in

- **One sign-in per person.** You use Partwise as you, on your own Claude Code sign-in, and everyone who uses it signs in as themselves.
- **Your logins stay inside Claude Code.** Partwise never opens Claude Code's sign-in or credential files, and never stores or sends your password or tokens. Each run gets Claude Code's own sign-in exactly as your environment has it, other tools' sign-ins are taken out of the run, and the runner injects no token (`tools/lib/run-env.mjs`, `tools/lib/runner.mjs`).
- **The doctor looks, it does not touch.** `doctor` checks the Node, git and Claude Code versions and reads no credential, token, settings or env file (`tools/lib/cli.mjs`; `tests/server/cli.mjs` traces its file reads).

## Usage and billing

- **Your plan or key, your bill.** Model usage stays on your own plan or API key and is billed to you by the provider. Partwise never resells it.
- **Unattended work runs on your own API key.** For runs nobody is watching, like a queue left going while you are away, plug in your own API key, set the way Claude Code itself reads it. The run environment passes Claude Code's own sign-in settings through untouched (`tools/lib/run-env.mjs`).

## Limits

- **Limit data comes only from Claude Code's own output.** That means the rate-limit lines in a run's stream, the limit message a run ends with, and the rate limits in the status line's JSON (`tools/lib/usage.mjs`, `tools/statusline.mjs`). Never an account usage page, never a network call, never a credential file.
- **Holds and resumes on the times Claude Code reports.** A limit in force holds new runs until the reset Claude Code reported, or for 15 minutes when it reported none, and new runs start again once that time passes. A hold never stops a run already going; it only keeps new ones waiting (`tools/lib/slots.mjs`).

## Independent, on your terms

- **Independent project.** Partwise is independent open source with no tie to Anthropic, the maker of Claude Code.
- **Your provider's terms apply.** Every run Partwise starts is a Claude Code run under your own agreement with your provider, and keeping to those terms is on you.
- **Not legal advice.** These notes say what the code does. What your terms allow is between you and your provider.

## When a note and the code disagree

The code wins, and this page has a bug: open an issue. Anything security-shaped goes the private way [SECURITY.md](../SECURITY.md) describes. The deep dives are [ARCHITECTURE.md](ARCHITECTURE.md) and [THREAT_MODEL.md](THREAT_MODEL.md).
