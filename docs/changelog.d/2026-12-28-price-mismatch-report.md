## 2026-12-28 - Price Mismatches report (T1.4)

- `20270502310000_price_mismatch_report.sql` (not applied when written) adds Reports > Operational > Price Mismatches: lines on posted chemical-sale invoices billed at a price other than the customer's quoted price. The invoice is read live, so un-posting or voiding it takes its lines off. On a split bill only the order customer's invoice is compared.
- For each order line the database keeps the quoted price in force when it was priced, in its own table (`order_item_quote_prices`) that no login can read directly. A quantity edit keeps it; a price edit on a typed line looks again (and keeps the old one when no quote is open); a line made from a quote or booking keeps the version it was made from; another product or unit looks again.
- New Order and order edit ask for one optional reason when a price differs from the quote. It never blocks a save. An invoice price change already asks why, and the report shows that reason.
- Only an admin can read the report; the database refuses everyone else. Only an admin or a sales rep can give a reason. Orders saved before this change have no kept price and are not listed, unless a line is added or changed afterwards.
- Proof: `scripts/smoke/prove-price-mismatch-report-real-schema.mjs`. Undo: `scripts/smoke/price-mismatch-report-reverse.sql`.
