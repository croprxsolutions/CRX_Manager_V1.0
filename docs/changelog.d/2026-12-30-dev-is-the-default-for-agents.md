## 2026-12-30 - Agent work goes into Dev, and no agent merges into staging or main

Mason, 2026-12-30 (`docs/manual/decision-log.d/2026-12-30-all-agent-work-goes-to-dev.md`).

- **Rules:** `AGENTS.md`, `ship.md` (new section "Dev"), `AGENT_COLLABORATION.md`, the skills, commands, loop briefs and
  manuals start work from `origin/Dev` and open PRs into `Dev`. The locked lines in `scripts/agent-guidance-locks.json`
  and their check changed with them.
- **Merge guards:** Claude's and Codex's both refuse a merge or auto-merge into `staging`, through one shared rule
  (`stagingMergeProblem` in `sol-risk-lib.mjs`). `main` was refused already. No existing check was removed.
- **Tools:** `luna-review.mjs`, `restamp-migration.mjs` and `agent-health-check.mjs` compare a branch cut from Dev with
  Dev (`scripts/lib/dev-base.mjs` reads it from the branch's history). The restamp refuses a migration already in Dev.
  The pre-push scope, the migration stamp check, the doc freshness check and the known-issues queue know Dev too.
- **Merges into `Dev`:** Claude may merge a checked PR there since #4757. A person still merges a Sol-list PR, a `.github/`
  change and Taha's own PRs, and the refusals now say so. The rules no longer wait for a go-ahead Max already gave.
- **PR-opening guard and session start note:** same rules as before, wording now names Dev first.

Not changed: `.github/`, releases and hotfixes, and Taha's and Max's teams' work on staging. The Sol proof tool still
cannot review against Dev (#4756), so a Sol-list PR into Dev is merged by a person.

The new merge rule is for our agents, not for the teams that work on staging, so it stays in `Dev`.

**Rollout:** a session follows the rules and guards of the folder it started in, so this reaches a folder once that folder
has this commit. Mason's main folder stays on `staging`, because releases to `main` are set up from there (Mason,
2026-12-30). Start agent work in a worktree cut from the new `Dev`. A person merges any PR already open into `staging`.
