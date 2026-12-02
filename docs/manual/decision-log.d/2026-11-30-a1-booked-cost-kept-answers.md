## 2026-11-30 — A1: how an order edit keeps the booked cost (Taha's answers to the A1 plan)

**Decision (Taha, 2026-11-30, applying Mason's 2026-11-25 rule in `2026-11-25-taha-review-a1-edit-keeps-booked-cost.md`):** a kept order line is judged below cost against its kept cost, and a line saved back unchanged (same product, same price, no more quantity) is not re-judged; rush order pricing (`price_order`) keeps taking today's cost; lines already re-costed are not repaired; no screen change for now (the kept cost is not shown on the line yet).
**Why:** the kept cost is the cost the line's profit and commission use, so "below cost" means below what that line is booked at, and an untouched line never asks for approval again. A rush line has no price until it is priced, so pricing is its first sale decision. The original cost of a re-costed line is gone.
**What this forbids/implies:**
- Enforced in `_enforce_below_cost_line` (`20270410100000`, A1 PR). Decisions 8 and 15 build on A1's body; no parallel change to that function.
- An agent must not "fix" a kept line to today's cost, nor backfill re-costed lines, without a new decision.
- Taha, 1 Dec (Dubai time), on the A1 Sol rounds:
  - **Q-B:** a line whose `cost_per_unit` is 0 but whose `cost_at_time_cents` is valid keeps that snapshot on an edit and sets `cost_per_unit` from it. A rush line still waiting for a price takes today's cost when it is priced. This replaces the plan's "a missing or zero kept cost takes today's cost" for that case.
  - **Q-A, accepted Sol HIGH:** the migration's preflight refuses an autocommit apply but cannot stop a client that runs the file statement by statement and carries on after an error. Accepted because every reviewed apply runs the file as one transaction (`scripts/apply-migration-file.mjs` wraps it in `BEGIN`), the same as A3 (`20270407110000`) and #2617 (`20270315073100`).
- Known residue: `docs/manual/known-issues.d/2026-11-30-a1-recosted-lines-not-repaired.md`.
