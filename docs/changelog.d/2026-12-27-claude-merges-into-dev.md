## 2026-12-27 - Claude may merge a checked PR into `Dev`

- Mason, 2026-12-27: Claude lands field work into `Dev` once all checks pass. Until now a person had to merge each one.
- The Claude merge guard no longer refuses `Dev`. The gates after that refusal now run for `Dev`: green checks, no open objection, exact head, Sol where required, no `.github/` change, and Taha's lanes need his Approve. Taha's own PRs and a PR with auto-merge armed are refused there. `pr-readiness` prints the lane line for `Dev` too.
- Unchanged: Codex merges only into `staging`; no agent merges into `main` or moves `Dev` into `staging`.
- Known limit: `write-codex-push-proof.mjs` reviews only against `origin/staging` or `origin/main`, and the guard rejects such a proof for `Dev`. So a Sol-list PR into `Dev` still needs a person to merge it until that tool learns `Dev` (a separate change).
- Not before Max says `Dev` is ready: `ship.md` now says so, and describes the `Dev` database and Edge Function jobs (Taha's review, 2026-12-29).
