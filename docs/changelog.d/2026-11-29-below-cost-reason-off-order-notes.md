## 2026-11-29 — New direct orders and bulk imports take the below-cost reason outside the notes (#2742, database part)

- New migration `20270409140000_below_cost_reason_off_order_notes.sql` (not applied live; record in `docs/reference/migrations.d/`). `create_direct_order`, `create_direct_order_with_credit_notice` and `bulk_import_order` gain `p_below_cost_reason text DEFAULT NULL`.
- The reason sent there (with the #2617 ` [shown:<fingerprint>]` marker) is bound to the list the prompt showed: if a price, cost or quantity changed, the save is refused with the new list. It is never saved in the order notes.
- Older screens still send the reason as a "Below-cost approved:" notes line and keep working; that line is now removed from the notes before they are saved, so sales reps no longer see approval reasons on new orders. Older orders are unchanged.
- The screen part (PR 2, after #2741) sends these two saves' reason through the new argument once this is applied on staging.
- Plan: `docs/plans/2026-11-29-below-cost-reason-off-order-notes-CONTRACT.md` (Astra challenge dispositions included). Proof: container prover `scripts/smoke/prove-below-cost-reason-off-order-notes-real-schema.mjs` (before and after, cases 1-13, rollback `scripts/smoke/below-cost-reason-off-order-notes-reverse.sql`). Not yet verified on staging.
