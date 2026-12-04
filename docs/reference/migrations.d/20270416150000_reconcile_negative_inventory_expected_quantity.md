**LOCAL CANDIDATE — NOT APPLIED.** Issue #2957. `20270416150000_reconcile_negative_inventory_expected_quantity.sql` (SQL sha256: `547f7ffa6ddc5a550e6030e93e4f8ba8437b50b9ac45b9df2caff00e4d7d3448`). The database checks the balance shown in Inventory Cleanup while holding the inventory row lock. Ea and Unit counts use the shared whole-item rule.

The migration pins the old function bodies and replaces both five-argument signatures in one transaction. The new wrapper grants execution to `authenticated`, and the implementation stays private. The receipt keeps its operation name and includes the displayed balance in its request fingerprint.

**Verification.** Run `node scripts/smoke/prove-reconcile-negative-inventory-real-schema.mjs` in Docker. The proof uses a disposable PostgreSQL database and rolls back its fixture writes. See the [behavior contract](../../plans/2026-12-04-reconcile-expected-quantity-CONTRACT.md).

**Cutover and rollback.** Coordinate the app and database switch. The prior screen's save will fail once the five-argument call is removed. If a migration check fails, the transaction restores the original function definitions. After a successful apply, prefer a forward correction that preserves the stock checks. Restoring the previous signatures would require a reviewed migration and the matching older screen, and would reopen both defects.
