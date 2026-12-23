## 2026-12-23 — Statement follow-ups after T2.1 (old receipts, past-dated guard, email cents, aging wording)

**Severity:** LOW. **Area:** Statements. **Status:** OPEN.
**Owner:** unassigned. **Tracked:** T2.1 (Track 2 December close), Sol round 1.

1. **Old-style receipts are not itemised.** A payment recorded through the older `payments` table, and kept only in the audit ledger, has no row linking it to an invoice. On the statement its amount prints as one undated line, "Earlier payments (not itemised)", under the invoice. The totals and balance are exact; only the date and check number of that payment are missing. Changing this needs a way to tie those old receipts to their invoices.
2. **[pre-existing] Past-dated statements do not check old-style receipts.** The check that refuses a past-dated statement when money moved after its date looks at Record Payment checks, prepayments, credits and write-offs, but not at the older `payments` table (`statement_customer_has_later_balance_activity`, m9 and `20270427150000`). A past-dated statement for a customer with such a receipt after the date could show today's balance on those invoices. Adding that table to the check closes it.
3. **[pre-existing] Statement email cents at extreme amounts.** The emailed statement formats the gross and credit totals through floating-point dollars, so a total in the trillions of dollars could print a cent off. Normal amounts are exact. Formatting from integer cents, as the PDF does, closes it.
