## 2026-12-23 — Tank corrections: rows the database cannot place, and closed warehouses

**Severity:** MED. **Area:** field application, mixer tablet. **Status:** OPEN.
**Owner:** unassigned. **Tracked:** #4649.

When a correction sends a row that names no job line, `_field_load_store_inputs` matches it to an earlier row of that
product and copies its supplier, job and rate. A second planned line of the same product and job is matched the same way.
Adding a product on the tablet never sends such a row. What is left:

1. **Not possible, nothing wrong saved.** A correction cannot add a second warehouse, source or same-job planned line of a
   product already on the tank; the tablet says to change the amount. A new tank can hold all of these.
2. **A saved unplanned row changed to a product already on the tank** can take the other row's supplier, job and rate.
   Older than #4649.
3. **The customer's own product beside CRX stock of it, on a job line with no rate.** Moving the CRX row to the customer
   row's warehouse files it as the customer's, so the CRX stock is put back and not drawn. With both in one warehouse from
   the start, any later correction of that tank is refused. Older than #4649.
4. **A row whose warehouse has closed since.** The tablet sends the closed warehouse, so the database refuses the whole
   correction, even for another row's amount. Until this is fixed, open the warehouse again for the correction. Older
   than #4649.
5. **A planned product picked from a new tank's full product list** is saved as unplanned CRX stock, also when the job
   planned it as the customer's own. The button for a removed planned product avoids it. Older than #4649.

Fix for 1 to 4: let a correction row keep the line, source and warehouse it was saved with, in a database change. Cases 1
and 3 are shown by the second test in `scripts/local-app/e2e/mixer-tank-correction-add.spec.ts`. Rules:
`docs/plans/2026-12-23-tank-correction-add-product-CONTRACT.md`.
