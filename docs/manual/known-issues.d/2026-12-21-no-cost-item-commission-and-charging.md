## 2026-12-21 — No-cost items can only be sold at $0 until commission skips them

**Severity:** MED. **Area:** Commission, quotes. **Status:** OPEN (planned, Part A2).
**Owner:** Mason and Taha (billing rule).

Mason chose (2026-12-21) that a no-cost item stays chargeable but never earns commission. Commission is a share of order or job-invoice profit, so charging for a $0-cost item would add its whole price to commission. Until the commission paths exclude no-cost lines, the database refuses any price above $0 on them (`NO_COST_ITEM_PRICE_MUST_BE_ZERO`). The exclusion touches Taha's billing functions and goes to him as a decision before code; see the A2 section of `docs/plans/2026-12-20-zero-cost-products-and-quote-line-release-CONTRACT.md`.
