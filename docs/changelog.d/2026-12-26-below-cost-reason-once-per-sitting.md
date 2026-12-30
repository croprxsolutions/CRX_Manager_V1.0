## 2026-12-26 - Quote page: a below-cost reason is asked for once in a sitting

- On the quote page, an admin who typed a below-cost reason is not asked again for the next save or order when the lines, prices, costs, customer and quantities (same or fewer) have not changed. A short message says the earlier reason was used. Anything else asks as before, and so do a page reload and an order for more than is booked (for example the rest at today's price).
- Screen only: no migration. The database still checks for an admin and logs an approval row on every save.
- Other screens that ask for a below-cost reason are unchanged. Restoring an earlier version still asks.
