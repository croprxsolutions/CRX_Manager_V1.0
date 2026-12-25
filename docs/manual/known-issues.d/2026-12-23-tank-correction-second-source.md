## 2026-12-23 — New tank: a planned product picked from the full product list is CRX stock

**Severity:** MED. **Area:** field application, mixer tablet. **Status:** OPEN.
**Owner:** unassigned. **Tracked:** #4649.

On a new tank, "Add a product" lists every product. A planned product picked there is saved as unplanned CRX stock, also when
the job planned it as the customer's own, and nothing says that it is on the tank already. The one-tap button for a planned
product that was removed avoids it. Older than #4649.

A correction has neither problem since `20270503110000_tank_correction_keeps_saved_rows` (not applied yet): it asks before a
product is added twice, and each row keeps its own line, supplier and warehouse. Fix here: give the new tank the correction's
question and its shorter list. Rules: `docs/plans/2026-12-23-tank-correction-add-product-CONTRACT.md`.
