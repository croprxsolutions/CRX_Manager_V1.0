## 2027-01-01 — A credited return takes its share of the commission back

- When a return is credited, the sale's pending commission drops by the returned share, for each rep. Before, the full commission stayed pending. Example: 20 gallons sold, 2.5 returned, $19.00 commission becomes $16.62. Other sales do not move. A return is counted in units, so a price changed on the invoice does not change what a rep's commission gives up.
- The Bottom Line P&L, Monthly Summary and month close take commission off too, in the month the credit is made. When the invoice charged the booked price it is the same amount; on a sale billed below its booking the reports had counted less commission, so they take off less. A closed month does not change.
- Voiding the credit puts the commission back.
- Commission already paid, or in a payout batch, is not changed on the commission row. Recovering it waits for the payout work (M16).
- Sales that already have a credited return are corrected once, when the database change is applied.
- Checked in a local database with invented sales, before and after the change: part billing, price changes, discounts, shared commission, split bills, closed months, two people working at once, and undo. Not checked against live data. Database change `20270507200000`, not applied yet. Built on Muhammad Taha Khan's design.
