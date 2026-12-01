## 2026-12-01 — Payment History and Month-End counted returned checks differently (X3/X7)

**Severity:** MED. **Area:** money/reporting. **Status:** FIXED ON BRANCH (`taha/x3x7-returned-checks`, migration `20270410120000`).
**Owner:** Taha. **Tracked:** X3 / X7 (week 6 #10).

Payment History dropped a returned check from the month it was paid and never took it off the month it bounced, so a
closed month's total changed after the close and the bounce month showed nothing; in one month the count differed from
Month-End's ("8 payments" vs "11 payments" for the same $1,918.00). Office also saw other totals than admin. Fixed: both
screens read one database list; see `docs/changelog.d/2026-12-01-payment-history-counts-like-month-end.md`.

Left as is, both screens alike: a Record Payment always has a payment date (validated CHECK
`allocation_sets_payment_has_date`), so none is ever undated. Both screens add old payments-table rows (none live) in
whole cents per row; new writes must be whole cents (NOT VALID check `payments_amount_whole_cents_20270410`), old rows
are not rewritten, and one that is not a finite amount is left out. Payment History reads all dates on every load
(measured about 285-450 ms for 6,128 rows); if history grows past that, it can ask for the shown dates only.
