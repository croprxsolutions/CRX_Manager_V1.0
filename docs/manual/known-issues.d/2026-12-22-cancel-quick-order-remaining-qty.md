## 2026-12-22 — Cancelling a quick delivery leaves the order lines' remaining quantity as it was

**Severity:** LOW. **Area:** Deliveries and invoices. **Status:** OPEN.
**Owner:** unassigned. **Tracked:** the PR that fixes cancelling a quick delivery with a draft invoice (migration `20270502170000`).

When a quick delivery is cancelled and its order closes, the order lines keep their remaining quantity instead of being set to zero. The order is cancelled so nothing is built from it, but reports that read that number may show it. This was already so before the quick-delivery cancel fix and the fix does not change it. Decide whether to zero it on an auto-cancelled quick order.
