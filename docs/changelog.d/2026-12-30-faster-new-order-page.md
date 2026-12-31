## 2026-12-30 - New Order: add several products at once, change a line's product, table and card layouts (T1.6)

- **Add products** opens the quote page's product picker and can stay open for several picks. The old Add Item button is gone. From 1024 px wide the lines are a table, below that cards.
- **Change product** on every line swaps the product and keeps the quantity. The price, unit size and cost become the new product's. If the quantity was typed in another unit, the line asks "Check the quantity" until it is edited or the units match again.
- **Rush orders** show the unit the database saves, locked. A product whose unit size is in another unit than its stock unit says early that the rush order will be refused.
- A line shows On Floor and Net together, says when the product is on one of the customer's open bookings, and shows an edited price in full at every width. Create waits, 10 seconds at most, while **Use $X** checks a quoted price.
- **Unit size box:** emptied, the line keeps its unit and the box shows it again when it is left. Edited, the line asks "Check the quantity" until the quantity is edited or the units match again. Before, 10 of 2.5 gal with the box emptied could be saved as 10 Gal.
- **Reload:** when New Order was opened from a customer's or a delivery's page, a typed price now stays after a reload. Before, it went back to the list price with no message.
- The note box on a line is gone: that note was never saved. The order's own Notes box stays.
- Screen only: no migration, and the create requests are unchanged except for a line with no unit (an older draft): it goes out with the product's own unit size. The quoted-price note needs `20270502230000_quote_price_lookup.sql` on the database. Without it the page works and shows no note.
- Known limits: `docs/manual/known-issues.d/2026-12-29-t1-6-new-order-followups.md`. Not verified on staging when written.
