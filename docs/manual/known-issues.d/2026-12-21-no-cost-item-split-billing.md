## 2026-12-21 — No-cost items in Split Billing are refused

**Severity:** MED. **Area:** Billing (Split Billing). **Status:** OPEN (same follow-up as blend tickets; Mason chose to ship it separately).
**Owner:** unassigned; Taha reviews (his billing lane).

The Split Billing writer (last defined in `20270224130000_split_save_refuses_blend_billed_job.sql`) refuses a resolved $0 price and requires a positive manual price, so a split that includes a no-cost item (for example water) cannot be saved, even when its other lines are payable. From `20270510120000` on, the refusal says to take it off the split, and the save does not ask about it when it is left off. Nothing is billed or charged wrongly. Fix: accept exactly $0 for a marked product while still refusing a missing price for unmarked products, with a real-schema proof. Decision log: `2026-12-21-no-cost-item-split-billing-later.md`.
