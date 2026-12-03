## 2026-12-02 - Stock edits and lot history (#2950, #2954, #2957, #2951)

- Migration `20270415120000_manual_inventory_add_admin_only.sql` makes Add Inventory require an active admin.
- Migration `20270415120100_retire_stock_keep_cycle_count_history.sql` preserves closed count history when stock is retired. Open counts still require their stock row. Reversal stops if a retired row had an adjustment that can no longer be undone.
- Migration `20270415120200_reconcile_stock_checks_seen_quantity.sql` compares the exact decimal balance that started the reconciliation and enforces whole items. Integrity Cleanup reloads the balance and clears the stale draft if stock changed.
- Migration `20270415120300_refuse_stale_application_lot_saves.sql` checks the lot version before saving. Lot Trace reloads the latest assignments after a conflict and gives the editor another chance to review them.
- Apply the database migrations first and deploy the frontend right after. Until each device reloads the new app (an installed app keeps its old screen until reloaded), new writes from old screens receive `STOCK_VERSION_REQUIRED` or `LOTS_VERSION_REQUIRED`. Reload the page once the frontend is deployed. Matching pre-change receipts still replay.
- The focused Vitest tests cover the screen behavior and SQL contracts. The migrations are local candidates. Database execution and concurrent transactions still need verification before release.
