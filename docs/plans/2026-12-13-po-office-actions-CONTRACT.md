# Supplier PO Office actions contract

## Outcome and authority

Allow active Office staff, sales reps and admins to see supplier PO headers and lines, submit an eligible draft, and cancel an eligible PO, including another staff member's PO. Office dollar cost fields remain unavailable, consistent with the M8 Office cost boundary. Existing non-dollar metadata labels on PO lines (cost provenance, review status, supplier-link and price-observation identifiers/timestamps) remain visible with the line data. The actor written to the activity feed remains the authenticated person. This is Mason's recorded December 13 decision in `docs/manual/decision-log.d/2026-12-13-supplier-po-team-actions.md` and issue #3608. It supersedes the November 30 M8 plan answer that Office has no purchasing access.

Change only the four functions that check the roles: public `submit_purchase_order(uuid, uuid, text)` and `cancel_purchase_order(uuid, text, uuid, text)` in `20261110160000_bind_money_inventory_replay_receipts_batch4c.sql`, and `public._section9_submit_purchase_order_serialized(uuid, uuid, text)` from `20260716120104_gauntlet_access_boundaries.sql` and `public._section9_cancel_purchase_order_serialized(uuid, text, uuid, text)` from the latest definition in `20270103180000_po_close_short.sql`. Use `CREATE OR REPLACE` with the existing signature and argument defaults. Add `public.is_office()` to each role predicate. Update only cancel's refusal text so it names active admins, sales reps and Office. Keep `public._submit_purchase_order_replay_impl_20261015(uuid, uuid, text)` and `public._cancel_purchase_order_replay_impl_20261015(uuid, text, uuid, text)` unchanged. Preserve authentication, actor binding, idempotency fingerprints, advisory locks, and every status, received quantity and active vendor bill check.

Add active Office to the existing `po_select` and `po_items_select` read policies, with `(SELECT public.is_office())` so the role helper is evaluated once per query. Use `ALTER POLICY` and preserve each policy's role, command, type and other predicate. Before and after, assert these are the only SELECT policies on these two tables. Leave every column grant unchanged. Recheck that API roles still cannot read any cost column or obtain table-wide SELECT. Office must not get rows from product supplier links, supplier price observations, vendor bills or receiving records through direct or embedded queries. The screen and route access are a separate app change. The detail page must keep Office hidden from new-PO creation, save/edit, receiving, receipt reversal, close-short, cost edit, import and delete. Only submit/cancel controls are added. The screen must say cancel can still be refused for a PO with a bill or other ineligible status, and must not present unavailable receipt history as complete.

## State and failure

- Submission transitions only a draft to submitted. Its status trigger increases inventory's on-order quantity by the unreceived line remainder and writes a `po_status_changed` activity event in addition to the submit event.
- Cancellation still refuses a missing, closed, fully received, stock-received, or active-billed PO. An already cancelled PO returns `already_cancelled` without another activity event.
- Inactive profiles and all other roles remain refused. Office may not act as another user.
- A null cancel actor argument remains permitted and records the authenticated Office user. A non-null mismatched actor is refused.
- A missing submit actor argument remains refused. Batch cancellation may be used by Office, and leaving the screen does not stop a confirmed batch; the screen shows the existing warning.
- Replays authorize the current actor before returning the saved result. An Office user cannot reuse another actor's replay key.
- The public role check happens before the nested implementation's role check and before a replay can return. Keep the middle replay-lock wrappers byte-for-byte unchanged.
- A successful submit or cancellation writes exactly two activity events, both attributed to the Office actor. Replays and refusals do not duplicate events or change inventory's on-order quantity.
- Cancelling a submitted, unreceived PO lowers on-order quantity by its open remainder. Cancelling a draft does not produce an on-order change.

## Proof cases

- When a second active Office user submits a sales rep's draft as themself, the PO submits and the event records that Office user. Verify through the real RPC against an isolated migrated local database.
- Repeat the same operation with the same key. The existing idempotency result returns without a second status transition or activity event. Verify in the local database.
- When Office submits as another actor or an inactive profile acts, the call is refused and no PO state changes. Verify in the local database.
- When an Office user queries the PO list, details and lines, they can see ordinary fields but cannot read cost columns. Verify with a separate signed-in active Office user against the local database.
- When Office cancels another person's eligible draft with null `p_performed_by`, cancellation succeeds and records Office as actor. When `p_performed_by` names another user, it is refused. When Office attempts a missing, closed, fully received, stock-received, or active-billed PO, each existing refusal is preserved. Re-cancelling an already cancelled PO creates no second event. Verify each case in the local database.
- When Office submits with missing or mismatched actor, or attempts to reuse another actor's replay key, the call is refused. Replays and refusals leave on-order inventory and activity event counts unchanged. Verify in local SQL.
- An Office submit increases on-order inventory by the exact unreceived quantity. Cancelling a submitted, unreceived PO subtracts exactly that remainder. Each success writes its action event and `po_status_changed`, both by Office. Verify through the real RPC in the local database.
- Office remains refused by `save_purchase_order`, `delete_purchase_order`, both receive functions, `reverse_receiving_record`, `close_purchase_order_short`, `set_purchase_order_item_costs` and `get_admin_cost_fields`. Also verify reads of product supplier links, supplier price observations, vendor bills and receiving records return no rows.
- Anonymous callers, inactive Office, driver, applicator and entity-recipient remain refused. Admin and sales behavior remains unchanged. Verify the role matrix locally.

## Delivery

Database-only change first, after `20270405130000_m8_office_role`, `20270423233000_office_reads_customer_prep_card` (which refreshed `is_office()` grants), `20270103180000_po_close_short`, and any newer migration that redefines these objects. Before apply, recompute the stamp above every branch, open PR and live high-water. The app change follows with route and submit/cancel controls for Office while leaving receiving controls hidden; it may merge only after the database migration is applied. On rollback, revert the app first, restore the former PO read policies and role checks second, and run M8's reverse migration only after this rollback. Office-created PO activity and status records remain valid. Use preflight and postflight fingerprints over body, security mode, strictness, volatility, leakproof, owner, settings, arguments, grants and policies. Pin the unchanged intermediate wrappers, active Office helper, replay receipt trigger operations, and unchanged cost-column restrictions. Require one transaction and stop on any drift. Re-review `scripts/db-invariant-sweeps/allowlist.json`, `.claude/schema-registry.json`, and update affected fingerprints from local migrated evidence. Add a migrations.d note and changelog record. Rollback is a separate reviewed SQL file that restores the former role checks and read policies with fingerprints in both directions. Do not apply against production.

## Open decisions

None. Mason settled the allowed roles and cancellation exclusions on December 13, 2026.
