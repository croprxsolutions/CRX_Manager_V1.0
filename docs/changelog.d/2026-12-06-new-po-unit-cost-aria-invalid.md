## 2026-12-06 - New Purchase Order: a blank or bad unit cost is marked invalid

- Part of #2683 (follow-up from #2638, pricing audit batch 2).

### What changed
- On New Purchase Order, an admin's unit cost box for a chosen product now has `aria-invalid` and a red border while the cost is blank or not a dollar amount, so screen readers announce it. The line and PO totals already show "—" then; that is now covered by a unit test.
- No cost math changed.

### Proof
- New test in `src/pages/NewPurchaseOrder.test.tsx` (blank, bad, then fixed cost); it fails on the old code.
- New Purchase Order tests pass (21); type check and lint are clean.

### Not verified
- Not checked in the browser.
- The PO cost modal's reload test after `PO_COST_CHANGED_SINCE_LOADED` (the other half of #2683) is not in this change; it lives in `PurchaseOrderDetail.tsx`.
