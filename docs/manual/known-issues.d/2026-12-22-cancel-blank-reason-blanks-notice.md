## 2026-12-22 — Cancelling a delivery with an explicit null reason fails

**Severity:** LOW. **Area:** Deliveries and invoices. **Status:** OPEN.
**Owner:** unassigned. **Tracked:** the PR that fixes cancelling a quick delivery with a draft invoice (migration `20270501120000`).

The screens supply default text for a blank reason. If a caller passes an explicit null reason to the cancel function, the notification or activity text built from it comes out null, hits a required-field constraint and the whole cancel rolls back. Already so before the quick-delivery cancel fix; the fix does not change it. Make the text fall back to a plain phrase.
