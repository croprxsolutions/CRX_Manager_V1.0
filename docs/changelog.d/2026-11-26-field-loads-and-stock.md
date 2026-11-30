## 2026-11-26 - Field loads and stock (database slice 2.1)

Adds the database foundation for batch-path field loads while leaving the release switch false. New jobs receive an immutable stock path from the setting at insertion; load confirmations, additions, corrections and leftover records are idempotent RPCs with revision snapshots and signed inventory ledger deltas. Batch jobs do not take stock at completion or through blend-ticket application records. Supplier source is stored on batch job chemical lines and copied into load snapshots.

The batch status guard blocks open jobs from jumping to completed or invoiced without the field-review marker, while preserving billing for reviewed completed jobs, invoice voids back to completed, and `at_completion` behavior.

The crew readers expose only mixing fields and follow explicit role and job-scope checks. Office users can also use the open-job picker. Cancel and soft-delete are refused for any job linked to a load, including a load corrected to zero.

The migration ships through staging first; it is not applied to production by this change. Keep `field_batch_stock_enabled` false until the field screens and office close are ready. Once a batch job exists, turning the switch off stops new batch jobs but does not make this migration safe to reverse.

Round 14 makes the costing helper use the stock path already resolved by `save_job`, including the original job path recovered for a new-job idempotency retry. A batch Customer-source line therefore remains zero cost after the switch is turned off, while outside-vendor costing stays on the normal CRX path. The old private helper overload is dropped; the migration checks that exactly one stock-path-aware overload remains.
