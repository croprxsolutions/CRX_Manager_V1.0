## 2026-12-21 — No-cost items: continue the migration review past round 5

**Decision (Mason, 2026-12-21):** Keep going: run round 6 and later rounds of the pre-staging apply review (and Sol) on branch `claude/zero-cost-and-quote-ambiguity` (migration `20270501100000_no_cost_item_products`) until it is clean, then finish the remaining reviews and open the PR to staging.
**Why:** Rounds 1-5 each found narrower gaps (history sources, line price fields, spray-job costs), all fixed and proven on the real-schema prover; the stop-rule design question was settled earlier the same day ("only newly added products").
**What this forbids/implies:** It allows more review rounds on this branch only. It is not approval to apply, merge or deploy; the live apply still needs Mason's separate yes and every gate.
