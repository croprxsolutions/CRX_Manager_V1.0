## 2026-12-07 - Staging catch-up warns on a stale migration stamp and explains the Sol round stop

Both mistakes cost a second catch-up on PR #3150.

- `write-codex-push-proof.mjs` (full run, `--dry-run`, `--carry-forward`) warns, never blocks, when a feature
  branch's added migration is not stamped above `origin/staging`, `origin/main` and the other open PRs, and
  prints the `restamp-migration.mjs` commands.
- The `SOL ROUND STOP` message says appending under an older entry does not count, names the new
  decision-log file and prints a template. The unfilled template does not unlock the round.
- `--dry-run` finds the branch's open PR for an unpushed commit, so the round can be checked before pushing.

Known gaps: it reads the local `origin/*` refs (fetch first); a catch-up that runs none of these commands
sees nothing; a dirty worktree stops a full run before the warning; hotfix and release branches are skipped.
