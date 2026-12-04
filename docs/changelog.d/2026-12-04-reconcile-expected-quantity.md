## 2026-12-04 — Protect negative inventory reconciliation (#2957)

- `20270417015000_reconcile_negative_inventory_expected_quantity.sql` replaces the reconciliation call with one that requires the on-hand balance shown to the admin. If stock moved, the save stops and reports the new balance without recording an adjustment. Ea and Unit counts must be whole numbers. The same retry still returns the original receipt. Local candidate pending verification in PostgreSQL.
