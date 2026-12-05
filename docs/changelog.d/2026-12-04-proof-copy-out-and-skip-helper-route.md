## 2026-12-04 — Proof copy-out allowed; owner replies go through a helper session in the PR folder

- `review-proof-guard.mjs`: one plain read (`cat`, `head`, `Get-Content`) of a file in `.claude/session-state`, or one plain copy (`cp`, `Copy-Item`) of it to an absolute folder outside every `.claude`, is no longer refused. Every write, move, rename or forge of a proof, and every write into a state folder, is still refused (tests pin both directions).
- `owner-approval-lib.mjs` (`hooklessSessionRefusal`), `owner-accept-sol-finding.mjs`, `owner-approve-migration.mjs`: when a session cannot hear Mason's reply, the note now says to open a `user_asked` helper session with `cwd` = the PR's checkout and `use_worktree: false`, and no longer suggests the Mason Desk or another chat.
