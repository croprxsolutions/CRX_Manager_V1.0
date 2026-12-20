# Supplier PO Office screen contract (screen half of #3608)

Reuses the settled database contract `docs/plans/2026-12-13-po-office-actions-CONTRACT.md` (PR #3878) unchanged. This file covers only the screen's own rules. Read at `origin/staging` 243f0a4294.

## Outcome and authority

- `src/appPages.tsx`: the `purchase-orders` page adds `office` to its roles. That one entry gives Office the list (`/purchase-orders`) and detail (`/purchase-orders/:id`) routes, the sidebar link, the command palette entry and the Settings › Page Access switch for Office, all derived from the shared page list. The deny list works as it does for every page: a denied Office user is sent away by `ProtectedRoute` and the switch writes the same `denied_pages` key `purchase-orders` that `caller_page_allowed('purchase-orders')` reads on the server.
- Default: Office has the page unless an admin switches it off, the same as every other Office page and the same as the server helper (allowed unless denied). Settled by Mason's December 13 decision ("Allow active Office staff…").
- `/purchase-orders/new` narrows its route roles to admin and sales rep, so Office cannot open new-PO creation by address.
- List page (`src/pages/PurchaseOrders.tsx`): Office gets row selection and the existing bulk actions (Export CSV, Download PDF, Cancel POs). New PO, Import from PDF and the import-recovery view stay admin and sales rep. Costs stay admin-only as today (`withAdminCosts`, the Total Cost and Value columns, the cost-review filter).
- Detail page (`src/pages/PurchaseOrderDetail.tsx`): Office sees Submit PO on a draft and Cancel PO on a draft or submitted PO. Office never sees Receive Items, Edit, Close Short, the cost buttons, Download PDF / Email (admin), vendor bills (admin), cost history (admin) or receipt reversal.
- Every offered action is allowed by the server under #3878; the screen offers less than the server allows for nothing new. The actor sent is the signed-in profile id, which the server binds to `auth.uid()`.

## State and failure

- Cancel confirmation (detail) and the bulk cancel confirmation (list) say a cancel can still be refused: a PO with a vendor bill, received stock or another status that cannot be cancelled stays as it is. The server's refusal message is shown as today.
- Receipt history: Office cannot read `receiving_records`. The screen does not query it for Office and shows "Receipt records are not shown to Office. Received quantities on the lines above are current." instead of "No items have been received yet."
- The batch-cancel progress banner and its existing warning (leaving the page does not stop the batch) show for Office as for everyone.
- Timing and retries reuse the existing idempotency keys and replay handling unchanged.
- Page Access revoked mid-session: the next server call is refused by #3878 and the error toast shows; the route guard applies on the next navigation.

## Delivery

Pairs with #3878 for release (that contract's Delivery paragraph). Merging this screen before #3878 is live would offer Office actions the server refuses, so this PR merges into `staging` together with or after #3878, never before.

## Proof cases (local Docker, combined branch #3878 + this one, invented accounts)

1. When an Office user opens Settings as admin › Page Access for Office, a Purchase Orders switch is listed; switching it off makes `/purchase-orders` redirect away for that Office user and removes the sidebar link; switching it on restores both.
2. When Office opens the list, no Total Cost / Value columns, no New PO or Import buttons; row selection and Cancel POs are offered.
3. When Office opens a draft PO, only Submit PO, Cancel PO and Create Task are offered; Submit moves it to submitted.
4. When Office cancels a submitted PO, it becomes cancelled; the confirmation says a cancel can be refused.
5. When Office opens a received PO, Receipt History shows the Office notice, not "No items have been received yet".
6. When Office goes to `/purchase-orders/new`, they are sent away.
7. When a sales rep opens the list and a PO, everything is as before (New PO, Import, Receive, Edit, Close Short).

## Cold challenge (Astra gpt-6.3-astra high, 2026-12-20, 24 findings)

Fixed in this PR:
- A cancel dialog opened on one PO is closed and its reason cleared when the route moves to another PO (Astra 1).
- A saved, unresolved receipt is only reopened for roles that may receive, so an account moved to Office never gets the receive form (Astra 3).
- The PDF import dialog only opens for admin and sales rep (Astra 2, the part this change touches; the cost dialogs and email were already gated on admin).
- Separate submit/cancel permission; management and receiving flags unchanged (Astra 7, already the design).
- Office receipt notice renders before every history loading/error/empty branch and says quantities are as of page load (Astra 13).

Proven in the local walkthrough instead of changed: Office data boundary, joins and exports (15), Settings/sidebar/palette/direct address and New PO (16), real refusal wording (17), Create Task (23).

Refuted or not new: release ordering (18) is the Delivery paragraph above plus #3878's; Office never sees the switch's effect before the database half is on the same environment, because both merge to `staging` together.

Follow-ups (behavior shared with sales reps today, or needing an admin to flip Page Access while Office is mid-action; not introduced by this change): Page Access revoked mid-session can make the list read as empty or leave cached exports and a running batch (4, 5, 6, 10); stale-draft cancel right after submit (8); cancel against a PO changed by someone else (9); bulk summary wording and `already_cancelled` wording (11, 12); unpaged detail lines (14); export scope wording (19); lines without a product hidden from Outstanding Items (20); cancel recovery guidance (21); cross-screen retry keys (22); role-specific help text (24).

## Sol round 1 fix (2026-12-20)

Sol HIGH: if this screen reached an environment before #3878, Office's PO reads would return no rows (not an error) and the list would say nothing is on order. Fix: `OfficePurchaseOrderGate` wraps the list and detail routes. For Office it calls the server's `caller_page_allowed('purchase-orders')` (EXECUTE granted to `authenticated` since 20270422210000) and mounts the page only on an explicit `true`; `false` shows "Purchase Orders is not turned on for your account", a failed check shows a retryable error. Before #3878 the helper answers `false` for this unknown key (it fails closed), so the screen can never show Office a misleading empty list, whatever the merge order. Admins and sales reps pass through without a call.

## Open business decisions

None.
