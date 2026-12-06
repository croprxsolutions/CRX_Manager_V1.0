## 2026-12-06 — Mixer can read the tank recipe of any open batch job

- New migration `20270417200000_mixable_job_recipe.sql` (not applied anywhere yet). Mason, 6 Dec: "Yes, add it".
- New read-only `get_mixable_job_recipe(p_job_id)`: any active applicator (assigned or not), admin or jobs-page sales rep can read the planned products of an open batch job (product, rate, unit, diluent, stock location and source: CRX stock, vendor, or Customer-supplied), so the mixer tablet can propose a first load. No prices or costs. Closed, deleted, invoiced or at-completion jobs, inactive staff, drivers and signed-out callers are refused.
- A Customer-supplied line comes back flagged `customer_supplied = true`; loading it through `confirm_field_load` by its line id draws no CRX stock.
- Proof: `node scripts/smoke/prove-mixable-job-recipe-real-schema.mjs`. Rollback: `scripts/smoke/mixable-job-recipe-reverse.sql`.
