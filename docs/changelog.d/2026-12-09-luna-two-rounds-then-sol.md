## 2026-12-09 - Agent tooling: Sol-list changes get two Luna rounds, then Sol up to five

What changed: `scripts/luna-review.mjs` stops a third whole-branch Luna round when the diff needs Sol (the same rule the merge guard uses) and sends the author to Sol; no re-plan flag lifts it. Off-list branches keep the six-round cap. `scripts/write-codex-push-proof.mjs` now refuses Sol round 6, not 5, until Mason's dated decision entry names the PR. `AGENTS.md`, `ship.md`, the codex-review skill and the guardrail docs say the same.

Why: Mason, 2026-12-09. Sol blocked about as often after a clean Luna loop as with no Luna, and Luna sees only the diff.

Proof: `scripts/luna-review.test.mjs` covers the stop at round 3 on a Sol-list diff, the refused flag, and off-list branches still running; `scripts/write-codex-push-proof.test.mjs` covers round 5 running and round 6 refusing.
