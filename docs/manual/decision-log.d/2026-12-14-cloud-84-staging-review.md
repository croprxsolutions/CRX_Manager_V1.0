## 2026-12-14 — Independent Codex review for the 84 staging groups

**Decision (Mason, December 14 request)** Use Codex Cloud with blind reviews for the [84 registered staging groups](../../loops/cloud-staging-84.md). Preserve production rules. The procedure first has to land under the previous rules.

**Why** Reserve Claude capacity without losing the independent challenge, workflow checks or final verification. Two different Codex models share a model family, so both must work blind and a separate verifier must replay the behavior.

**Effect** For eligible fixes only, change the reviewer assignments in plan-contract and the staging workflow, and replace the [December 13 final Opus pilot](2026-12-13-final-opus-review-pilot.md) with two fresh, revision-bound final reviews plus replay. Leave all other reviews, production authority, technical gates and the original pilot outside that scope intact. Park missing capabilities. To roll back, stop intake and revert this policy through a reviewed PR before resuming under the prior procedure.
