## 2026-12-23 - Customer statements: payments under each invoice, Condensed and Full layouts, 4-box stub (T2.1)

**Database.** Migration `20270502110000_statement_activity_rows.sql` (local candidate, not applied) adds to every invoice row of `get_detailed_statement_data`:

- `activity`: each check or other payment ("Payment received: Check #2214"), prepayment applied, credit memo applied, write-off, early-pay discount and returned check, oldest first, reductions negative and a returned check positive. The invoice total plus its activity always equals the balance printed. A payment with no payment date is dated the day it was recorded, as on the running statement. A check, and a returned check, prints one "#" whether it was saved with a check number (with or without a "#") or, from Invoice Detail, with only a reference; the reference comes back without the "#". When the records behind one amount do not explain all of it (an imported or hand-edited amount), the rest prints as one undated line at the end ("Earlier payments (not itemised)", "Earlier prepayment applied", "Earlier write-offs and discounts", "Earlier credits applied", or "Balance adjustment" when it adds to what is owed), so a statement never fails because of it.
- `job`: for a field job billed as one invoice per grower, the whole job across those invoices on this statement's dates: the job's acres (from its saved fields, so thirds of 10 acres read 10.00, not 9.99) and each grower's name, acres and acre share, with an amount only on this customer's own share and no job total or price, or null. The Full layout uses it to print the whole job and every grower's share.
- `customer_id` on each grower share, so the statement marks "this account" by account, not by farm name. Another grower's share no longer carries its amount: with its acres it would give that grower's private rate, which stays private like their price.

**Statement PDF and dialog.** The statement is rebuilt to the approved design:

- Condensed: one block per open invoice with its activity rows and "Net Due (<invoice>)".
- Full: the same blocks plus products, price per acre, "Whole job (all growers)" and every grower share on splits.
- The top aging bar is gone; the stub shows 0-29 / 30-59 / 60-89 / 90+ days and Total open, remit-to and Amount Paid. Later pages repeat the company, farm, page "n of N" and column header; an invoice block that runs over a page says where it continues.
- The PDF and the emailed statement both label the total "Balance".
- The statement dialog offers Condensed / Full, an as-of date and grower shares (Full only), and resets to the defaults every time it opens, so a cancelled date never prints.

Batch statements (Month End Close, AR Aging) and emailed statements use the same layout.

Proof: `prove-statement-activity-real-schema.mjs` in the Docker harness (red before the apply, green after; the rest of the payload is identical; a second apply stops at its preflight), plus `smoke-detailed-statement-balance-disclosure.sql` and `smoke-statement-opening-balance.sql` after the apply; statement vitest files for the PDF, email and dialog. Not run: `prove-statement-prepay-local.mjs` (needs the local-app walkthrough lane, whose port check does not run on macOS); no live or staging database was touched. Follow-ups: `docs/manual/known-issues.d/2026-12-23-t2-1-statement-followups.md`.
