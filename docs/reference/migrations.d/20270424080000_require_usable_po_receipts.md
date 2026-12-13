**LOCAL CANDIDATE — NOT APPLIED.** `20270424080000_require_usable_po_receipts.sql` (SQL sha256: `51d28c03f9d6954c5c7c1ac6820d4e5e6845e1c13bf8525feff875fa9cd7a44c`). Requires Good or Short on new purchase-order receiving records and on changes to a receipt's condition. The usable quantity continues through the existing receiving operations.

**Staging prerequisite for both receiving migrations.** Keep the database branch local until the supplier PO screens have merged into staging and the staging deployment has succeeded. Record the screen PR and deployment in the database PR. Verify PO Detail and Quick Receive offer only Good and Short and refuse obsolete saved requests. Recheck that the Short browser scenario is on the target branch. Hold the database change if any check fails.

Both receipt operations return a saved reply before attempting a new write. Historical labels, filters, notices and admin reversals remain available. Roll back in a new migration by dropping `a2_require_usable_po_receipt` on `public.receiving_records`, then dropping `public._require_usable_po_receipt()`.

Run `scripts/smoke/prove-usable-po-receipts-local.sql` on the disposable local staging schema before applying the migration. The proof creates invented historical receipts, installs the migration in the same transaction, exercises the receipt operations, and rolls back the fixtures and trigger.
