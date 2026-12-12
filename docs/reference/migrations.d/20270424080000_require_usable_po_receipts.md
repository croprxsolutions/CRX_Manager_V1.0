**LOCAL CANDIDATE — NOT APPLIED.** `20270424080000_require_usable_po_receipts.sql` (SQL sha256: `2b2654fd872212d9c0d0bc440e6503e432d7debe458f747dd8fdbeaaa1bc7767`). Requires Good or Short on new purchase-order receiving records and on changes to a receipt's condition. The usable quantity continues through the existing receiving operations.

Ship the screen restrictions before this migration. Both receipt operations return a saved reply before attempting a new write. Historical labels, filters, notices and admin reversals remain available. Roll back in a new migration by dropping `a2_require_usable_po_receipt` on `public.receiving_records`, then dropping `public._require_usable_po_receipt()`.

Run `scripts/smoke/prove-usable-po-receipts-local.sql` on the disposable local staging schema before applying the migration. The proof creates invented historical receipts, installs the migration in the same transaction, exercises the receipt operations, and rolls back the fixtures and trigger.
