## 2026-11-30 — New orders and bulk imports send the below-cost reason in its own argument (#2742, screen part)

- `withBelowCostReason` (`src/lib/belowCostApproval.ts`) now sends the admin's reason for `create_direct_order` and `bulk_import_order`, with its #2617 ` [shown:<fingerprint>]` marker, as `p_below_cost_reason`. The notes go as typed; an older "Below-cost approved:" line in them is dropped before sending.
- A new order's approval is now bound to the list the prompt showed: if a cost changes while the prompt is open, the save is refused and the new list is shown again (walkthrough `scripts/local-app/e2e/below-cost-retry-binding.spec.ts`).
- Needs migration `20270409140000_below_cost_reason_off_order_notes.sql` on the same database first (applied on staging 2026-11-30 by #2795). The migration's header still says these two screens call without `p_below_cost_reason`; that is no longer true. To roll back, roll the screen back before the migration.
