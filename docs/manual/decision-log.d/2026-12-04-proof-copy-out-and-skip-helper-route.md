## 2026-12-04 — Proof copy-out allowed; owner skips shown through a helper session in the PR folder

**Decision (Mason, 2026-12-04, "do both", after the Codex-fix orchestrator retro):** (1) the review-proof guard lets a single plain read or copy of a saved proof out to a folder outside `.claude` through; (2) when a session cannot hear his skip or approval, the agent opens a `user_asked` helper session in the PR's checkout (`use_worktree: false`) that shows the summary and records his reply, instead of the Mason Desk.
**Why:** workers W1-W3 were each refused copying their proofs into the closeout folder, and on #3083 the Desk attached an app hint to every message, so "skip 1 2" was never a lone line; the helper in the PR folder worked first time.
**What this forbids/implies:**
- Writing, moving, renaming or forging a proof, and any write into a state folder, stays refused. Proof integrity is still enforced by the wrapper-only proof writers, the push-proof gate's Sol proof hashing and CI.
- Accepted residual (Mason, 2026-12-04, "Yes, ship both", after Terra stopped at two guard rounds): a second process the agent started could swap the copy's destination folder for a link between the guard's check and the copy. It needs a deliberate hidden setup, like a script that writes the file itself, and proofs stay bound to their head.
- The 2026-11-23 rule that his reply counts wherever the summary was shown word for word is unchanged; only the advised route changes.
