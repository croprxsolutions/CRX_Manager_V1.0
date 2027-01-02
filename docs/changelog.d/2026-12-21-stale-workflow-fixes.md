## 2026-12-21 - Ten out-of-date passages corrected in agent workflows

Claude Code's prompt audit found instructions that newer rules or facts had overtaken. Each was checked against current code, `ship.md` or the live migration list before editing.

- **Database reviewers** (`rls-security-reviewer`, `migration-drift-reviewer`): the v0.5.0 accepted-issues list is removed, as its own text and the 2026-12-18 decision require once the release ships. All 24 v0.5.0 migrations are in the live list. The accepted issues stay open in `docs/manual/known-issues.d/2026-12-18-v050-accepted-job-followups.md`.
- **`new-rpc`**: uses the migration stamp helper instead of today's date, which the apply gate refuses.
- **`overnight-bug-hunt`, `codex-driven-bug-hunt`**: branches start from `origin/staging`, not `main`. The second also drops dated connection details.
- **`codex-gauntlet`**: reviews a feature against `origin/staging` and follows the review order and round limits in `ship.md`.
- **`rollback`**: logs to `docs/changelog.d/`, not the closed `docs/CHANGELOG.md`.
- **`deploy-edge-function`, `migration-drift-reviewer`**: counts that had gone stale are gone.
- **`pdf-output-reviewer`**: reports every finding its checks name, MED and LOW included.
- **`preflight`**: one shouted line is now a plain sentence.

No guard, gate or locked line changed.
