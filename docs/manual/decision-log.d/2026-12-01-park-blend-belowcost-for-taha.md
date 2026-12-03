## 2026-12-01 — Blend below-cost follow-ups (#2743) wait for Taha

**Decision (Mason, 2026-12-01, "Park"):** the three follow-ups in the 2026-11-30 known issue "Blend-ticket below-cost approval (#2743)" are parked for Taha.
**Why:** all three need shared below-cost or invoice-save code (`_enforce_below_cost_line`, `_raise_below_cost_reason_list`, `save_invoice`) that chemical-sale invoices and quotes also use.
**What this forbids/implies:** do not build these in the field or blend lane; the known issue's Owner is Taha until he picks them up.
