## 2026-12-01 — M5: how the early-pay discount is taken (Taha's answers to the M5 plan)

**Decision (Taha, 2026-12-01, applying Mason's 2026-11-04 billing answers and the 4 Nov plan):** "paid in full by the discount date" is judged by the payment date typed on Record Payment (a prepay by the day it was applied), not the day it is entered. The discount is taken automatically, by the database, when the payments leave exactly the offer; it is not prorated and a credit memo is not a payment. The minimum ships first (an admin sets the offer on each posted invoice); the customer default follows Mon 7 – Wed 9 Dec; Month-End and P&L lines and the statement's own row come with M11–M13. Design OK 2026-12-01: a near-miss line suggests the discounted amount with the rest to prepay (a suggestion only), a hint names the invoice a check matches, Auto-Allocate is unchanged.
**Open with Mason (built on the recommended answers, one function each):** the base is the invoice total less sales tax, charges included (`_early_pay_discount_base_cents_20270410`); a prepay applied by the date counts (`_early_pay_prepay_counts_20270410`).
**Why:** a mailed check entered a day late still earns it; the rule reads only the rows, so every money path gives the same answer; Chem Man shows the discount taken 5 times in 4 years.
**What this forbids/implies:**
- Enforced in `_early_pay_discount_sync_20270410` and the trigger `invoices_early_pay_discount_20270410` (`20270412140000`).
- An early-pay discount earns no commission (Mason 2026-11-25): it is a write-off row, never an invoice line or a payment; M16 must count cash and prepay only.
- Known limits: `docs/manual/known-issues.d/2026-12-01-m5-early-pay-known-limits.md`.
