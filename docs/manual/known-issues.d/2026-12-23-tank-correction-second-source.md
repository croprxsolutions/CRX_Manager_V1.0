## 2026-12-23 — A tank correction cannot add a second source of a product already on the tank

**Severity:** LOW. **Area:** field application, mixer tablet corrections. **Status:** OPEN.
**Owner:** unassigned. **Tracked:** #4649.

If a saved tank lists the customer's own jug of a product and some CRX stock of the same product also went in, a
correction cannot add the CRX part. `_field_load_store_inputs` gives an extra row that names no job line the source of
the row already there, so the CRX part would be saved as the customer's and take no stock. The tablet stops that row and
says to tell the office. A new tank can hold both. Fix: let a correction row say it is CRX stock, in a database change.
Rules: `docs/plans/2026-12-23-tank-correction-add-product-CONTRACT.md`, rule 5.

The new-tank form has a related gap: a planned product removed from the tank and added back from the full list is saved as
unplanned CRX stock, not under its job line. The correction form already links it (`pickInCorrection`).
