## 2026-11-26 - Field loads and stock (database slice 2.1)

Adds the database foundation for batch-path field loads while leaving the release switch false. New jobs receive an immutable stock path from the setting at insertion; load confirmations, additions, corrections and leftover records are idempotent RPCs with revision snapshots and signed inventory ledger deltas. Batch jobs do not take stock at completion or through blend-ticket application records. Supplier source is stored on batch job chemical lines and copied into load snapshots.

The crew readers expose only mixing fields and follow explicit role and job-scope checks. Office users can also use the open-job picker. Cancel and soft-delete are refused for any job linked to a load, including a load corrected to zero.

The migration ships through staging first; it is not applied to production by this change. Keep `field_batch_stock_enabled` false until the field screens and office close are ready. Once a batch job exists, turning the switch off stops new batch jobs but does not make this migration safe to reverse.
