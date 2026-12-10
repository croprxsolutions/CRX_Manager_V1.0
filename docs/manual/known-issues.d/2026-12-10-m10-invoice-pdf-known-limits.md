## 2026-12-10 — M10 invoice PDF (Chem Man layout): known limits left after the Sol r3 review

**Severity:** MED / LOW (each line). **Area:** Billing / invoice PDF. **Status:** ACCEPTED. **Owner:** Taha. **Tracked:** M10 (taha/m10-invoice-pdf-chem-man).

Every line below changes only the words or the activity log's detail; the totals and the total due always come from the stored invoice totals, and the log prints only when its rows end exactly at the stored balance.

MED (Sol r3; Taha 10 Dec: record, do not fix in M10):

- Returned checks (M9): the allocations stay active, so the payment rows no longer sum to the paid total; the log prints one undated "Payments" row instead of each check and its return.
- Payments recorded before allocations existed (legacy `payments` rows) and any ledger read over its row cap collapse to one undated total for that kind.
- A backdated payment (dated before the sale) prints above the sale row's order only by date, and "Paid in full on" shows that earlier date.
- Single and list print use the invoice totals loaded with the page and a fresh ledger read: money posted in between gives a stub and total due from the page load (stale), while the log then prints nothing (it no longer ends at the balance).
- The combined one-page-per-payer file reads each payer's invoice when Print is pressed; an edit saved to a payer between its header read and its lines read can mix the two in that payer's pages.
- The download re-check refuses when a payer disappears or is voided, but a payer that becomes readable after the page loaded is not added.
- A Print started on one invoice still downloads after the user goes Back to another invoice (the print outlives its route).
- Old Print: a company email of about 75 characters pushes the invoice number in the page footer past the right edge.
- The pre-M5 "Discount Earned (if paid early)" line (field applications, or a chemical sale while M5's read is missing) ignores its discount date; chemical sales with M5 print "ended" instead.

LOW (deferred):

- Other payers' pages in a one-page-per-payer file show no Salesperson for Office and reps (`profiles` is admin-only).
- No finance-charge (FIN) row in the activity log until M12.
- Vendor is not printed on the item lines.
- Per-payer pages print the whole sale's lines, not only that payer's share of each line.
- The print dialog's payer list shows bare percentages for a per-line Bill Split.
- The remittance stub cuts a long customer name to one line.
- The letterhead prints on the first sheet of each invoice only, not on continuation sheets.
- Pre-existing, unchanged by M10: route ownership checks on Print, cached totals on the list, and Old Print's EPA option.
