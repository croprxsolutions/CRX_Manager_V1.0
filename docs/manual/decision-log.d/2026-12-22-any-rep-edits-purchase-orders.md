## 2026-12-22 — Any sales rep can still edit any purchase order

**Decision (Mason, 2026-12-22):** Any rep can still edit any purchase order, not only the rep who created it (issue #4344).
**Why:** This is how the app already works, and Mason chose to keep it.
**What this forbids/implies:** Do not limit Edit PO to the order's creator, on the screen or in the database, without a new decision. The other limits stay: only an admin sets costs, and a line cannot be changed once it has been received or once the order has a vendor bill.
