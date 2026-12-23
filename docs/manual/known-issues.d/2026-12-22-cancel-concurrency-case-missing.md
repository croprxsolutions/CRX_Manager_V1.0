## 2026-12-22 — No test yet for two cancels or a payment landing at the same moment as a quick-delivery cancel

**Severity:** LOW. **Area:** Deliveries and invoices. **Status:** OPEN.
**Owner:** unassigned. **Tracked:** the PR that fixes cancelling a quick delivery with a draft invoice (migration `20270502000000`).

The cancel zeroes an invoice only if it still has no payment, prepay, write-off or credit when the row is written, so a payment landing at the same moment is refused rather than wiped. The local database proof checks one cancel at a time. Add a proof with two sessions (a cancel and a payment, and two cancels of the same delivery) to show the refusal and the lock order.
