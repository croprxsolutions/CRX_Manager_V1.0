## 2026-12-15 - New Order: a changed form on an already-sold draft is kept as a new draft

- **Bug (regression from #3766).** Two tabs restored the same New Order draft. After tab A created the order,
  tab B, changed to another customer or with edited lines/notes, showed "This order was already created",
  sent nothing, linked to tab A's order, and "Start a new order" wiped tab B's edits.
- **Fix.** The finished-draft marker (`crx_new_order_finished`) now also stores the sold form's signature.
  When Create is pressed on a draft that already became an order and the form differs from what was sold,
  the form keeps its edits under a new draft id, the "newer changes stay on this page as a new draft" notice
  shows, and nothing is sent on that press. A second Create press makes the new order.
- **Unchanged.** An identical stale tab, and markers written before this change (no signature), are still
  refused exactly as before. No order is ever created without a fresh Create press. No database change.
- **Tests.** `NewOrder.duplicate2826.test.tsx`: changed form kept as a new draft then created on the second
  press with the new draft id; identical form with a signature still refused. `newOrderIntent.test.ts`:
  signature round-trip, non-string signature ignored, `markEffectsRan` keeps it.
