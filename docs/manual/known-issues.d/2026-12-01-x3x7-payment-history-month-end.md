## 2026-12-01 — Payment History and Month-End counted returned checks differently (X3/X7)

**Severity:** MED. **Area:** money/reporting. **Status:** FIXED ON STAGING (PR #2817 `31f8ffd89`, migration `20270412120000`; re-checked 2026-12-02: not in `origin/main`, migration record still "local candidate, not applied").
**Owner:** Taha. **Tracked:** X3 / X7 (week 6 #10).

Payment History dropped a returned check from the month it was paid and never took it off the month it bounced, so a
closed month's total changed after the close and the bounce month showed nothing; in one month the count differed from
Month-End's ("8 payments" vs "11 payments" for the same $1,918.00). Office also saw other totals than admin. Fixed: both
screens read one database list; see `docs/changelog.d/2026-12-01-payment-history-counts-like-month-end.md`.

Left as is, both screens alike: a Record Payment always has a payment date (validated CHECK
`allocation_sets_payment_has_date`), so none is ever undated. Old payments-table rows (none live) must be whole cents:
the migration refuses to apply while any row breaks that, and the NOT VALID check `payments_amount_whole_cents_20270410`
refuses new ones; nothing is rewritten. Payment History reads all dates on every load
(measured about 285-450 ms for 6,128 rows); if history grows past that, it can ask for the shown dates only.

**Accepted by Taha, 1 Dec (Sol round 5 HIGH):** Month-End's "N payments, less M returned checks ($X)" line reads the
returned-checks total as a browser number, so it can be off by a cent only above $90 trillion of returned checks in one
month (2^53 cents). Month-End's other figures have shared this limit since before X3/X7. Payment History adds its own
totals in exact (bigint) cents.
