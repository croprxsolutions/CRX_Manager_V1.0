## 2026-12-23 — A tank correction cannot add more of a product already on the tank as its own row

**Severity:** MED. **Area:** field application, mixer tablet corrections. **Status:** OPEN.
**Owner:** unassigned. **Tracked:** #4649.

When a correction sends a row that names no job line, `_field_load_store_inputs` matches it to an earlier row of that
product and copies its supplier, job and rate. A second planned line of the same product and job is matched the same way.

1. **Not possible, nothing wrong saved.** The tablet does not add a second warehouse, source or same-job planned line of a
   product already on the tank. It says to change the amount instead. The same product planned for another job can be added
   and keeps its own supplier, job and rate. A new tank can hold all of these.
2. **Still guessed.** A new tank can hold the customer's own product, on a job line with no rate, beside CRX stock of it from
   another warehouse. If a correction moves the CRX row to the customer row's warehouse, the database files it as the
   customer's, so the CRX stock is put back and not drawn. With both in one warehouse from the start, any later correction
   of that tank is refused. Older than #4649. The tablet has no check for it.

Fix: let a correction row keep the line and source it names, in a database change. Shown by the second test in
`scripts/local-app/e2e/mixer-tank-correction-add.spec.ts`. Rules: `docs/plans/2026-12-23-tank-correction-add-product-CONTRACT.md`.
