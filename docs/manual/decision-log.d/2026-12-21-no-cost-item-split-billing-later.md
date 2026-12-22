## 2026-12-21 — No-cost items: Split Billing in the same follow-up as blend tickets

**Decision (Mason, 2026-12-21):** Split Billing, and any other billing screen that safely refuses a no-cost item, stays out of the first no-cost item release (`20270429180200_no_cost_item_products`). One follow-up PR that Taha reviews covers them together with blend tickets.
**Why:** Split Billing reads a $0 price as "no price" and refuses to save, so nothing is billed or charged wrongly. Teaching it otherwise changes Taha's billing code and adds review rounds; the incident that started this work was a quote.
**What this forbids/implies:** The first release covers quotes, orders, regular invoices and spray jobs. A review finding that another billing path *refuses* a no-cost item goes to the follow-up; a path that would *bill, charge or pay on* one wrongly still blocks this release. Known issue: `docs/manual/known-issues.d/2026-12-21-no-cost-item-split-billing.md`.
