## 2026-12-02 — Price history checks the unit of older selected costs

- Issue #2598. The supplier price history chart uses verified per-inventory-unit amounts. Historical costs with an unknown or incompatible unit remain visible at their recorded amount in the list, labelled “not converted.”
- The migration updates an admin-only report. Stored prices, costs, and invoices are outside this change.
- The component test checks the label and that the legacy amount is absent from the chart. The Docker proof script checks a pound-based cost on a product now tracked in eaches, valid matches and conversions, rounding, and admin access. The Docker proof passed (`PRICE_HISTORY_COST_UNITS_PROOF_PASS`) on 2026-12-06.
