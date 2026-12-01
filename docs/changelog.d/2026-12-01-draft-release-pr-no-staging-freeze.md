## 2026-12-01 — A draft release PR no longer freezes staging for agents

Mason (2026-11-24): release PR #2388 blocked every agent merge into `staging` while it was open,
and he asked that a draft release PR not count as "open" for that guard.

What changed (`.claude/hooks/sol-risk-lib.mjs`, `releaseFreezeProblem`, shared by Claude's
`pr-merge-guard.mjs` and Codex's `.codex/hooks/production-action-guard.mjs`):
- The one GitHub call now returns each release PR's number and draft flag. Draft release PRs are
  skipped; a ready (non-draft) release PR still refuses an agent's staging merge, naming it.
- Still fail closed: a missing or non-boolean draft flag, or an unreadable answer, refuses.
- The refusal now says to retry once the release merges, closes or goes back to draft.

Docs: `.claude/commands/ship.md` › Staging and `docs/reference/agent-guardrails.md`.

Proof: `node .claude/hooks/sol-risk-lib.test.mjs` (draft alone → allowed; draft + ready → refused
naming only the ready one; ready → refused; missing/null draft flag → refused), plus the unchanged
`pr-merge-guard` and `production-action-guard` suites.
