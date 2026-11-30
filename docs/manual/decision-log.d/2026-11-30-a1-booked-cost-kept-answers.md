## 2026-11-30 — A1: how an order edit keeps the booked cost (Taha's answers to the A1 plan)

**Decision (Taha, 2026-11-30, applying Mason's 2026-11-25 rule in `2026-11-25-taha-review-a1-edit-keeps-booked-cost.md`):** a kept order line is judged below cost against its kept cost, and a line saved back unchanged (same product, same price, no more quantity) is not re-judged; rush order pricing (`price_order`) keeps taking today's cost; lines already re-costed are not repaired; no screen change for now (the kept cost is not shown on the line yet).
**Why:** the kept cost is the cost the line's profit and commission use, so "below cost" means below what that line is booked at, and an untouched line never asks for approval again. A rush line has no price until it is priced, so pricing is its first sale decision. The original cost of a re-costed line is gone.
**What this forbids/implies:**
- Enforced in `_enforce_below_cost_line` (`20270410100000`, A1 PR). Decisions 8 and 15 build on A1's body; no parallel change to that function.
- An agent must not "fix" a kept line to today's cost, nor backfill re-costed lines, without a new decision.
- Known residue: `docs/manual/known-issues.d/2026-11-30-a1-recosted-lines-not-repaired.md`.
