## 2026-12-03 - Remove four unused agent commands

Phase 4 item 12 of the 2026-12-03 usage review. Removed `/foundation-ultra-review`, `/architecture-weakness-audit`, `deploy-check` and `update-docs` (Claude sources plus their generated `.agents/` copies). None was used in the 14 days before 2026-12-03. None has a live caller: no script, hook, test, scheduled task, routing table or enabled Codex skill config uses them. Two text pointers were updated: `codex-gauntlet` (routes "safe to ship?" to `preflight`) and `audit`.

Kept on purpose: `map-drift-audit` (the migration reminder hook offers it), `rollback` and `quick-fix` (incident paths), `review-workflow` (ship.md routes to it), `codex-driven-bug-hunt` and `gauntlet-section` (used), `overnight-bug-hunt` and its workflows (read by the locked guidance check), and the Codex-facing review commands. The review-command family was not merged, because `codex-cross-review`'s evidence steps are still referenced elsewhere.

Rollback: `git revert` this commit restores all four. Their prompt bodies stay under `docs/audits/*-prompt.md`.
