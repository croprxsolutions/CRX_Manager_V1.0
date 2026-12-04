## 2026-12-04 — Opening balances: summary statement and year-end summary wording

**Severity:** LOW. **Area:** Billing / statements. **Status:** ACCEPTED. **Owner:** Taha. **Tracked:** M14, M11.

The summary statement still lists an opening balance as "Invoice INV-…" (the amount is right; the detailed statement says "Opening balance from Chem Man"), until M11 rebuilds statements. The customer year-end summary counts an opening balance in "total invoiced" until the full M14 version. One figure per customer: there is no per-invoice history from Chem Man, so its age is the due date entered. A payment dated before the opening balance is allowed, as for any invoice.

A backdated opening balance (as-of date before the day it is entered) is posted on the day it is entered: as-of aging and the detailed statement for a date between the as-of date and the entry day leave it out, while the transaction statement lists it on its as-of date. Any backdated invoice behaves this way; the dialog defaults the as-of date to today, so this only shows when an admin picks an earlier open-month date.
