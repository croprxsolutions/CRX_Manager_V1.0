## 2026-12-22 — Cancelling a quick delivery tells admins about a posted invoice but not a paid or overdue one

**Severity:** LOW. **Area:** Deliveries and invoices. **Status:** OPEN.
**Owner:** unassigned. **Tracked:** the PR that fixes cancelling a quick delivery with a draft invoice (migration `20270502000000`).

When a cancelled delivery leaves an order-level invoice behind, admins are notified only if it is posted. A paid or overdue invoice is also left in place with no notice. This was already so before the quick-delivery cancel fix and the fix does not change it. Decide whether admins should be told for those statuses too.
