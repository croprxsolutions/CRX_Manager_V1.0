## 2026-12-01 - Codex's guard refuses every merge; readiness shows the owner hold

Codex's production guard now refuses any merge (`gh pr merge`, the GitHub merge connector, nested shells) before reading the pull request, so "Codex stops at PR readiness" is enforced instead of only written. `npm run pr-readiness` now prints NOT READY for a PR whose title carries `[HOLD FOR MASON]`. One item stays logged in `known-issues.d/2026-11-24-codex-delivery-automation.md`: checking that the Luna and Opus pre-push reviews ran on the pushed head.
