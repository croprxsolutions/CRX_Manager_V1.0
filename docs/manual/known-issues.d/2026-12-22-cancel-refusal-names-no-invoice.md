## 2026-12-22 — The refusal when a delivery cancel is stopped by an invoice does not name the invoice

**Severity:** LOW. **Area:** Deliveries and invoices. **Status:** OPEN.
**Owner:** unassigned. **Tracked:** the PR that fixes cancelling a quick delivery with a draft invoice (migration `20270502170000`).

When a cancel is stopped because an invoice has money recorded on it, or because it was posted and then unposted, the plain-English message says what to do but not which invoice. In a bulk cancel the person cannot tell which delivery to leave out. The database message does name the invoice, but the app's wording table returns fixed text. Fix by letting the wording carry the invoice number.
