## 2026-12-22 — A delivery cancelled with no reason blanks the text of the admin notification

**Severity:** LOW. **Area:** Deliveries and invoices. **Status:** OPEN.
**Owner:** unassigned. **Tracked:** the PR that fixes cancelling a quick delivery with a draft invoice (migration `20270501120000`).

If a delivery is cancelled with no reason typed, the notification text built from the reason can come out empty instead of saying no reason was given. Already so before the quick-delivery cancel fix; the fix does not change it. Make the text fall back to a plain phrase.
