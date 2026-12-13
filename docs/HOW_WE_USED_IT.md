# How we used it

Partwise did not start life as a weekend demo with a cute logo. Before it had a name, its author ran it as the build crew for their own projects, and it kept receipts the whole time. This page is the receipts.

Every number here is recounted by a script from the tool's own records: task files, critic verdicts, the guard log and the merge log. The page shows each count rounded down and each rate rounded to the nearest 5 percent, so you get the scale, not the exact figures. Receipts, not vibes.

## The parts loop, at scale

The loop is boring on purpose. A task comes in, a planner splits it into parts, the parts run as headless Claude Code sessions, a critic judges each part, and whatever passes gets queued to land. Parts that touch a repo work in their own git worktree, so parts never fight over a checkout.

- **Over 2,600 tasks** went through it.
- They turned into **over 4,900 parts**.

Nobody babysat that. Well, the critic did, kind of. Keep reading.

## The critic gate

A part gets judged by a critic: a separate session that did not write the thing and has no reason to be nice about it. On parts that change code, the verdict names the exact commit it judged, so "but I fixed it after" does not count. (That pin showed up partway through, so the oldest verdicts do not carry it.)

- Of **over 3,800 judged parts**, **over 3,300** passed on the first verdict.
- That is a **first-pass rate of about 85%**.
- The rest, **about 15%**, got sent back with notes (REVISE or FAIL). Tough love.

So the critic is not a rubber stamp, and the agents are not hopeless either. Balance, or whatever.

## Guard holds

The guard is a hook in front of every tool call, and it fails closed: if it cannot decide, the answer is no. Agents are very confident. The guard is not impressed.

- It held **over 5,900 tool calls** in total.
- **Over 5,300 were flat denies**: blocked, logged, with a note on what to do instead.
- **Over 500 paused** the seat that tried it until someone reviewed the hold.

Fun fact: of all those holds, **over 60 were the hook itself running out of time**, and it still said no. Fail closed means fail closed.

## Landings

Passing the critic is not the same as shipped. Branches go through a merge queue, and a change that is on hold never sneaks in inside somebody else's merge.

- **Over 2,500 branches landed**, each with its own merge-log line and its own commit.

## What this page will not tell you

No names, no project list, no per-project breakdown, no prompts, no task titles. That is not modesty, that is the masking rule. You get the shape of the work, not the work.

## How the numbers were counted

A recount script reads the records and writes every number down with the file and field it came from. Each count on this page is that recount rounded down, and each rate is rounded to the nearest 5 percent. It counts:

- tasks: every task record;
- parts: every part those tasks spun up;
- first-pass: the first critic verdict of each judged part (parts that never got a verdict stay out of the math);
- guard holds: every line the guard hook wrote to its log, deny or pause;
- landings: every line of the merge log, unique by repo and commit.

The script runs against private records, so you cannot rerun it yourself. Fair. It is still the reason we are comfortable printing any of this.
