# MISSION: known-issues orchestrator — OFF, do not run

Turned off 2026-12-31 at Max's request (review of PR #4638). Do not run this with `/run-loop` or by hand, and do not start workers from it.

Why: agents do not pick up `fix soon` issues or open PRs into `staging` to fix them. Active bugs and tasks live only on the [project board](https://github.com/orgs/croprxsolutions/projects/1), and Max's team decides which findings become tasks. Findings go on Mason's private list (`.claude/commands/ship.md` Step 6).

The earlier mission text is in git history. Turning it back on needs Max and Mason to agree and a reviewed change to this file.
