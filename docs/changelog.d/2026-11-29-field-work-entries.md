## 2026-11-29 - Field 2.2: work entries, Ready for review, and office close for batch field jobs

Adds the database foundation for slice 2.2: pass-based batch work entries, load segments, versioned review history, extra-field notes, acre closures, “Ready for review” marker, legal records on office close, and batch-only safety guards. Stored job statuses remain unchanged. Production batch creation stays disabled until the documented review, billing, and corrections dependencies are live.

Also re-emits `record_field_load_leftover` to close the verified 2.1 scope gap where any applicator could edit leftover/carry details on an open batch load. The original mixer and callers scoped to linked jobs keep access.

Migration: `20270410110000_field_work_entries.sql` (local candidate). The requested `20270316170000` stamp was too early for the checked-in sequence. `origin/staging` uses `20270409200000` for `blend_invoice_below_cost_lines_approvable.sql` and later added `20270410100000_order_edit_keeps_booked_cost.sql`; this migration was restamped to `20270410110000` so it follows the current staging chain.
