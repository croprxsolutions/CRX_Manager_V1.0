## 2026-12-09 - Agent tooling: Codex pushes no longer need a pre-push Opus review

What changed: `ship.md`'s Codex delivery policy, the codex-review skill, the owner playbook and the guardrail reference no longer ask for a clean Claude Opus 5.5 review before each Codex push. `.claude/hooks/review-receipt-lib.mjs` stops listing a missing Opus receipt, so Codex's push warning names only a missing Luna review.

Why: Mason, 2026-12-09. Across 32 of these reviews it found one real serious code problem.

Proof: `.codex/hooks/production-action-guard.test.mjs` covers the warning naming only Luna, a Luna on another commit not counting, and no warning once Luna ran.
