## 2026-12-20 - Final Opus review pilot dropped

Mason dropped the final Opus review pilot (2026-12-13) on 2026-12-20. Removed: the rule sentence in `AGENTS.md`, the "Final Opus review" section of `.claude/commands/ship.md`, the notice both merge gates printed at a staging merge, the `final Opus review:` line in `npm run pr-readiness`, every use of the warning library `.claude/hooks/final-opus-review-lib.mjs` with its tests (nothing loads that file any more), and the matching lines in the `terra-build` skill and the guard reference. `docs/workflows/OPUS_FROZEN_REVIEW.md` now describes an on-request review.

The notice never refused a merge, so no merge decision changes. Codex-written code keeps Luna, Sol and the Codex delivery policy; CI, Sol proofs and Taha's lanes are untouched. Decision: `docs/manual/decision-log.d/2026-12-20-final-opus-review-dropped.md`.

Proof: both merge-guard test suites, the readiness tests, the agent-workflow tests, agent health and the guidance check were run before the PR.
