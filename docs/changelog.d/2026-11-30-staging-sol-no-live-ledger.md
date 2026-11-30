## 2026-11-30 - A staging Sol review no longer reads the live migration ledger

- `scripts/write-codex-push-proof.mjs`: `findAppliedHistory` now takes the pinned review target and returns no applied
  history, before any git or ledger work, unless that target is `origin/main` (hotfix/release). A feature branch reviewed
  against `origin/staging` therefore never spawns `scripts/lib/read-applied-migration-sql.mjs` and every migration it
  adds gets Sol's ordinary full review. Main-bound reviews keep the 2026-11-08 applied-history matching unchanged.
- Why: a staging-only migration (not yet live) can never match the ledger, yet the ordinary staging Sol run still
  queried production for it. The ordinary staging Sol run must not need production access.
- Known strict-side cost: a feature branch that merged `origin/main` after a hotfix (before the back-merge) shows that
  hotfix's already-live migration as added; Sol now reviews it in full instead of as history. A detached-HEAD Sol run is
  pinned to `origin/main` and keeps the old ledger read.
- No gate loosened: same model, effort, base pin, sanitized review workspace, proof shape, 24-hour window and merge gates.
  A staging review can only get the stricter full review. Regression tests in `scripts/write-codex-push-proof.test.mjs`
  show a staging (or untargeted) call never invokes the ledger reader and main still matches.
