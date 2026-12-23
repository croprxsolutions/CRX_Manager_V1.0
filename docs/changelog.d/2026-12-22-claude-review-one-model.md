## 2026-12-22 — A Claude staging review counts only when the pinned model did all of it

`scripts/run-claude-review.mjs` reported CLEAN when the pinned model was one of several listed, while
`.claude/commands/claude-review.md` says nothing else may be listed. The wrapper now applies the written
rule and lists the models it saw when it refuses a run (#4498).

The extra model came from a subagent the reviewer started. The reviewer is now given only `Read`,
`Grep` and `Glob`, as the guide already described, so it cannot start one. This applies to every scope.
