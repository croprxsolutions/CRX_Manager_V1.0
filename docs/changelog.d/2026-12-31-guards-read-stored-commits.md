## 2026-12-31 - The push and apply guards share the Git setting of the other checks

- `.claude/hooks/codex-push-guard.mjs`, `.codex/hooks/production-action-guard.mjs`, and `migration-apply-lib.mjs`, `migration-landing-gate-lib.mjs` and `owner-approval-lib.mjs` under `.claude/hooks/` read committed files with the Git setting the Git hooks already use.
- The rules, limits and exemptions of every guard are unchanged.
- Tests: each guard's own test file checks the settings its Git commands really receive, through `gitCommandsSeen` in `git-test-env.mjs`.
