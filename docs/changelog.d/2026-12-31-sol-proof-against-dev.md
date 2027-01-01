## 2026-12-31 - The Sol proof tool reviews against Dev

Closes #4756. Rule: `docs/manual/decision-log.d/2026-12-31-claude-merges-sol-list-prs-into-dev.md`.

- **Sol tool** (`scripts/write-codex-push-proof.mjs`): a feature branch cut from `Dev` is reviewed against `origin/Dev`, by the
  same history check `luna-review.mjs` uses. `staging`, hotfix, release and detached checkouts are unchanged.
- **Merge check:** a proof made against Dev counts for a PR into `Dev` only, and a `staging` or `main` proof never counts there.
  A Sol-list PR into `Dev` without a clean, current proof is refused with the usual steps. `pr-readiness` and the Taha review
  request use the same rule, so both now work for such a PR.
- **Catch-ups stay with a person:** Claude's merge check refuses a PR into `Dev` that carries `staging`'s own commits, because
  an agent's squash would drop them from Dev's history (Luna's finding on this change).
- **Stricter into `Dev` than elsewhere:** a proof with a skipped finding never counts, and a branch that merged newer `Dev`
  after its review needs a fresh review.
- **Restamp:** a Dev branch's proof carries over a migration restamp, as a staging branch's does.
- **Not changed:** a `skip` of a Sol finding works only for `staging` and `main`.

A session uses the tools and guards of the folder it started in, so this reaches a folder once it has this commit.
