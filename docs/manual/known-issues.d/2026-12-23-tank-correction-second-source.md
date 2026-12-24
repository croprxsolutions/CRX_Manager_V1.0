## 2026-12-23 — A tank correction cannot add a second source of a product already on the tank

**Severity:** LOW. **Area:** field application, mixer tablet corrections. **Status:** OPEN.
**Owner:** unassigned. **Tracked:** #4649.

If a saved tank lists the customer's own jug of a product and some CRX stock of the same product also went in, a
correction cannot add the CRX part, or the reverse. `_field_load_store_inputs` files an extra row of a product under the
row already on the saved tank, with that row's source, even when the new row names its own planned line. The tablet stops
that row and says to tell the office. It also stops a third warehouse of one product, which the database cannot match.
A new tank can hold all of these. Fix: let a correction row keep the line and source it names, in a database change.
Rules: `docs/plans/2026-12-23-tank-correction-add-product-CONTRACT.md`, rules 2 and 5.
