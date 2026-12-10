**APPLIED LIVE 2026-12-10 05:26:15 UTC**, ledger version `20261210052615` carrying name `20270419190100_year_end_usage_per_unit` (release v0.3.0; read-only ledger check 2026-12-10). Issue #1933. `20270419190100_year_end_usage_per_unit.sql` (SQL sha256: `844c0db0476af1f9afd33e3723dfbe3c04dedd72e360790d93cf588a358187a8`). Mason, 2026-12-06 (Sol round 3 on the unit gaps branch): the customer year-end summary lists a product's usage once per unit instead of adding amounts recorded in different units together (600 g and 16 oz printed as "616").

`get_customer_year_end_summary(uuid, integer)` is re-emitted from `20270307180000` (preflight md5 `cfdeae60a2726f32f3936a0bfeabaf2e`) with one change: the product-usage rows also group by the line's sold unit, rate unit and applied unit (trimmed, case-folded). The postflight checks the new body md5, owner `postgres`, SECURITY DEFINER, VOLATILE, the fixed search path, no anon EXECUTE and authenticated EXECUTE. No rows are written. Apply after `20270419190000_field_app_pricing_unit_gaps.sql`, which first lets field invoices record gram products in ounce rates.

Recovery: re-emit the `20270307180000` body in a reviewed migration.

The disposable real-schema check `node scripts/smoke/prove-field-app-unit-gaps-real-schema.mjs` reproduces the mixed row before this file and observes one row per unit after it.
