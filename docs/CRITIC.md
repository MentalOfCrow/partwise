# The critic

Every part gets judged by a critic: a separate Claude Code run that did not write the work, reads the part's brief, and says PASS, REVISE or FAIL. It has no reason to be nice about it. That is the point.

This page is two things: how the gate around the critic works, and the brief a critic works from. Each rule below lives in code, and each section names the file, so you can check it yourself. The three suites that pin all of it are `tests/core/critic-class.mjs`, `tests/core/critic-verdict.mjs` and `tests/core/revise-limit.mjs`.

## What a verdict does

When a critic ends, the dispatcher (`tools/lib/dispatch.mjs`) reads its verdict:

- **PASS**: the part is done.
- **REVISE**: the part goes another round with the critic's notes, up to its last round (see the revise limit below).
- **FAIL**: the part failed. Wrong or unsafe in a way a retry will not fix.

## How big a look it gets

Before its critic starts, `tools/lib/critic-class.mjs` sizes the part's change from `git diff --numstat base...HEAD`:

- **docs-only**: every changed file is Markdown or under `docs/`.
- **tests-only**: every changed file is under `tests/`.
- **small**: 3 files or fewer, under 150 changed lines.
- **full**: everything else.

The first three get a diff-only critic. The diff goes in its prompt (cut at 40,000 characters, and it is told when that happens). It may run `git diff`, `git show` and `git log`, nothing else, and it reruns no suite: it judges the diff and the test counts the part's report gives. It gets 10 minutes. At 10 it is stopped, and that round's retry is the full critic.

Some changes are always full, however tiny:

- `tools/hq.mjs` and `tools/lib/dispatch.mjs`;
- any path that names the guard, the hooks, secrets or security, so `config/guard-lists.json`, everything in `tools/hooks/` and the suites in `tests/guard/`;
- landing code;
- the critic gate's own files: `tools/lib/critic-class.mjs`, `tools/lib/critic-verdict.mjs`, `tools/lib/critic-slots.mjs`, `tools/lib/verdict-trust.mjs` and `tools/lib/revise-limit.mjs`.

A part is also full when its task asked for thorough rigor, when it has no worktree, when it is a merge or QA part, when nothing is committed past its base, when it holds a binary file, or when its evidence was still missing after its one resume (next section). Size is a numstat, not a vibe.

## The evidence gate

Before any critic starts, `evidenceGate` in `tools/lib/critic-class.mjs` checks that the part brought receipts:

- a commit past its base on its branch;
- test counts in its report, one line per suite: `<suite>: <n> passed, <m> failed` (a change of docs only skips this one);
- the commit those runs saw, as `head <sha>`.

Something missing? The part's own session resumes once to add it, and no critic round is spent on that. Still missing after the resume, in the same round? It goes to the full critic as it is. Once per round, so nobody gets nagged forever.

## The verdict and its evidence

A critic answers in a fixed shape, `SCHEMA` in `tools/lib/critic-verdict.mjs`: `verdict` (PASS, REVISE or FAIL), `notes` and `evidence`. Its prompt ends on `VERDICT_LINE` from the same file, which says:

- PASS if every criterion is met.
- REVISE only with evidence, in the evidence field: the unmet acceptance line as `line <n>`, a failing command with its output quoted, or a breach of the Test changes rule the prompt also carries (`TEST_CHANGES_LINE` in `tools/lib/strategy/run-prompt.mjs`): a weakened test, or a SECURITY suite changed without the user's grant, naming the test file.
- Points only about the final report's text (its line cap, wording, layout or a missing report line) are notes, never REVISE.
- FAIL if it is wrong or unsafe in a way a retry will not fix.
- Notes under 120 words.

Then `judge`, in the same file, holds the critic to it:

- a REVISE only about the report's text becomes a PASS that keeps its notes (`format-only`);
- a REVISE with no evidence becomes a PASS that keeps its notes (`no evidence`);
- a security, secret, guard, hook or weakened-test concern is never demoted, evidence or not.

So "this could be cleaner" stays a note, and "the guard lets this through" always bites.

## Pinned to the commit it judged

A PASS is for one commit, not for a branch. When a critic ends, the dispatcher records its entry on the part as `part.critic`: round, verdict, notes, evidence, class, time and `head`, the full sha of the part's branch at that moment.

`passAt(part, commit)` in `tools/lib/verdict-trust.mjs` is true only when that entry says PASS and its `head` is exactly that full commit, 40 or 64 hex characters. Pushed again after the PASS? False. A short sha? False. REVISE or FAIL? False. "But I fixed it after" does not count.

`criticGate` in `tools/lib/critic-verdict.mjs` runs that check for every head a task wants to land, and it also reads each critic part's `CRITIC.md`, whose line 1 must be `PASS <full sha>` for that same head. Anything less holds the landing: nothing lands, every branch is kept, and the hold says what each critic said. A PASS for some other commit is held as stale.

`criticWords` in `tools/lib/verdict-trust.mjs` puts a verdict in plain words, like `PASS (small change, diff-only critic)`: the verdict and its class, never who judged it.

## The revise limit

Rounds run out. When the critic still says REVISE on the part's last round (`atLimit`: its round is at or past its `maxRounds`), `onReviseLimit` in `tools/lib/revise-limit.mjs` stops it right there:

- the part's status becomes `revise-limit`, which is not done, so the task stays open;
- `part.reviseLimit` keeps the last notes, the evidence and the commit the critic judged;
- one `revise-limit` event goes to the event log, and one line goes to the task's thread.

That is all it does. No fix task, no backlog item, no new worktree, no Needs you item, and nothing restarts the part on its own. A person reads the notes and either cancels the task or plans the fix as a new one. Parts that depend on the stopped part get told why they wait (`deadEndWait`): they now wait on a person, not on a dependency that is never going to finish.

## How many critics run at once

`tools/lib/critic-slots.mjs`: critics take at most half of the worker slots, and always at least one (`criticCap`). There is also a short-run lane with one slot by default (`SHORT_SLOTS`, 3 at most).

## The brief, if you are the critic

1. **Be independent.** You wrote no commit of the work you judge. Check `git log <base>..<head>` and say who wrote what. If any of it is yours, stop and say so.
2. **Pin the head.** Name the full sha you judge and the branch it sits on. Check that exact commit out on its own and run everything there. A branch that keeps moving is not a head.
3. **Run the tests at that commit.** Give each command with its counts, `<suite>: <n> passed, <m> failed`. If a run dies early, rerun what it did not finish and say so. A red the diff cannot reach is not this part's hole, but show why it cannot reach it.
4. **Check the brief line by line.** Take the acceptance lines one at a time. For each, say whether it holds, with the file and line that prove it.
5. **Keep nits apart from holes.** Nits and older bugs go in their own list. They do not block, and they never get to be a REVISE.
6. **State your assumptions.** Whatever you decided because the brief did not say, write it down.
7. **Close with the verdict,** by the rules above. A critic part writes `CRITIC.md` with line 1 as `PASS <full sha>` or `HOLES <full sha>`. `readVerdict` in `tools/lib/critic-verdict.mjs` decides on that line alone, and a line 1 with no verdict never reads as a PASS.

## What a critic never does

- **Edit the work.** Both critics run with Edit, Write and NotebookEdit denied: `runOptions` in `tools/lib/critic-class.mjs` for the diff-only one, the critic start in `tools/lib/dispatch.mjs` for the full one. The diff-only one cannot even start node.
- **Push, merge or land anything.** Landing is the merge queue's job. The critic's job ends at the verdict.
- **Pass what it did not run, or fail on a feeling.** Receipts both ways.
