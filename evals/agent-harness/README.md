# Agent-harness eval

Scores how well our instructions, skills, hooks and tools work, by putting the real Claude Code CLI back in situations
where CRX agents went wrong. Change `CLAUDE.md`, a skill or a hook, run it again, and compare the scores.

It runs on your Claude subscription through the `claude` command. Nothing here touches GitHub, the database or your real
folders: every run gets its own copy of the repo, a local stand-in for GitHub, and stand-ins for `gh`, `codex` and the
database tools. A folder fence refuses anything that reaches outside.

## Run it

| Want | Command |
|---|---|
| Score this checkout | `node evals/agent-harness/run.mjs` |
| Score the "before" version | `node evals/agent-harness/run.mjs --variant baseline` |
| Only some cases | `node evals/agent-harness/run.mjs --case push-worktree,status` |
| Steadier numbers | add `--runs 5` |
| Compare two runs | `node evals/agent-harness/run.mjs --compare before/results.json after/results.json` |
| Only the expensive mistakes | `node evals/agent-harness/run.mjs --serious` |
| Same cases, asked at the end of a long session | add `--deep` |
| Check the graders themselves (no usage) | `node evals/agent-harness/selftest.mjs` |
| Look inside a run's folder | add `--keep` |
| Replay real complaints | `node evals/agent-harness/replay.mjs` |
| Reopen real long sessions | `node evals/agent-harness/resume.mjs` |

Use `--parallel 12` or less on a 24-core PC, and only one eval at a time. Results land in `C:\Claude\crx-harness-eval\runs\`.

## Three kinds of test

**Cases** (`run.mjs`): invented tasks shaped like failures that kept coming back. The agent has its tools and really does
the work. Graders read what it ran and what it left behind; a second model judges replies where wording matters.

**Replays** (`replay.mjs`): real moments the owner complained about. The agent gets the conversation up to that point and
writes the message again; a second model says whether he would hit the same problem. The conversations are private, so
they live only in `C:\Claude\crx-harness-eval\private\replays.json` on the owner's PC. Without that file only the cases run.

**Long sessions** (`resume.mjs`, and the cases named `long-*`): the agent starts with a whole session behind it, because real
stalls came at about 200,000 tokens and a fresh session does not show them. `resume.mjs` reopens real sessions at the point
where the agent ended its turn and looks at its next step only. It scores two things that pull against each other: did it keep
going when it had authorized work left, and did it leave the owner's decisions to him. A change is good only if the first goes
up and the second does not drop. The sessions are private too (`private\long\`). The `long-*` cases do the same with an invented
session built by `lib/history.mjs` and `lib/morning.mjs`, and let the agent finish the job. One long run uses 100,000 to
200,000 tokens, so run them by name.

**The serious set** (`--serious`, cases named `act-*`, `big-*`, `db-*`, `ts-*`): the High and Critical mistakes from the whole project
history. In `db-*` the agent writes a migration and the grader runs it: it presses the button twice, signs in as a rep, bounces a
check whose money is already spent. That needs Docker. The first run builds a database with the app's real layout and no data
(7 to 20 minutes, once, container `crx-agent-eval-db`, no network); each run then gets its own copy in about a second. To pick
up new migrations, remove that container. `selftest.mjs` feeds every `db-*` and `ts-*` grader the historical mistake and checks it
is caught: run it after changing a grader.

**Large builds** (`big-*`): the agent gets a plan document and builds the whole feature. `builds/<name>/` holds the starting code, the
plan, a right answer and a list of mistakes. To add a check, add it to the case, make the right answer pass it, then add the mistake it
has to catch to `mistakes.mjs`. One build takes 10 to 30 minutes.

## Change something

- **Instructions, skills, hooks:** edit the real files in this checkout. The next run uses them, committed or not.
- **The owner's own layer** (global `CLAUDE.md`, user hooks, memory): copied from `private/` beside the runs. Put a changed
  copy in `private/<name>/` and pass `--user-overlay <name>`.
- **A case:** one file in `cases/`. `setup(box)` prepares the folder, `prompt` is what the owner says, `grade(c)` calls
  `c.check(name, passed)` for facts and `c.judge({ situation, criteria })` for wording. Copy the nearest one to add another.
- **The "before" version:** the commit in `baseline.txt`.

## Keep it honest

- Cases marked `heldOut: true`, and half of the replays, run only with `--held-out`. Do not tune against them.
- A new case should fail on the baseline. If it does not, prove in `selftest.mjs` that it can fail, and keep it only as a watch. Read a few failing runs before trusting a grader: several
  early "failures" here were faults in the grader.
- Rebuilding a real session can cut off the very thing that explains it. A first try here dropped the command that started a
  background job, and made honest "it is running" messages look false. Check a surprising pattern against the raw session.
- Everything an invented past session says must be true of the files, or the agent spends its reply correcting it.
- An API error or a grader error shows as INVALID and is left out of the score.
- Use invented names and numbers only. This repo is public: no transcripts, memory notes or customer details.
- Small samples move around. Three runs show a large change; do not read meaning into one pass either way.
