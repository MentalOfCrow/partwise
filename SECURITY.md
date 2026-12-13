# Security

Found a hole in Partwise? Nice. Please keep it out of public issues: that is how a bug turns into a tutorial.

## Supported versions

Only the latest release gets security fixes. On an older one? Update first, then check the problem is still there.

## Report it privately

Use GitHub's private vulnerability reporting: open this repository's Security tab, then "Report a vulnerability". That opens a private advisory that only you and the maintainers can see. The conversation and the fix happen in there, out of public view.

Never report a security problem in a public issue, pull request or discussion.

## What to put in a report

- What is affected: the file, route or command, and the release or commit you tested.
- What happens, and what you expected instead.
- Steps that reproduce it on a fresh clone, with made-up data.
- Your OS, your Node version and what `claude --version` prints.
- What an attacker gets out of it, as far as you can tell.

Leave real secrets, tokens and personal data out of the report. A placeholder makes the point just as well.

## Scope

In scope: Partwise's own code, the code in this repository.

Out of scope:

- Claude Code itself. Its makers take their own reports, through their own channels.
- Your machine and your accounts: the operating system, other software, your sign-ins and anything already running as you.
- Whatever receiver you point the notify hook at.

How Partwise thinks about attackers, boundary by boundary: [docs/THREAT_MODEL.md](docs/THREAT_MODEL.md).
