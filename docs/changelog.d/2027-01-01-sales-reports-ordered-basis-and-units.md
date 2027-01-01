## 2027-01-01 - Sales Reports says "ordered" and keeps units apart; purchase prices show their cents

No database change.

- **Sales Detail no longer names an invoice beside an order line.** The report picked the line's newest invoice, so an 80 gal order delivered 60 then 20 showed all 80 gal beside the 60 gal invoice, and later beside the 20 gal one. The screen, search, CSV and PDF now show the order number. Quantities, totals, each payer's share and who sees cost are as before.
- **Every tab, CSV and PDF says the amounts are ordered amounts**, less any standing discount on the order's invoices, as the report already worked them out. It also says that a sale split by percent shows each payer's share while a sale split by field shows in full under its main customer. Staff get a link to Reports > Operational > Chemical History for posted invoice lines (only when Page Access lets them open Reports); a sales rep is told it lists only customers whose commission split includes them. Customer View has no link, because that page shows cost to an admin. `/reports?report=chemical_history` opens it directly.
- **Units are never added together.** 88 gal and 50 lb showed as "138 Units Sold"; the card, the grouped tabs, the CSV and the PDF now show "88 gal · 50 lb" ("88 gal; 50 lb" in the CSV). A line with no unit shows as "(no unit)".
- The grouped report sends no units, so they come from the Sales Detail lines of the same filters, used only where those lines add up to the group's own quantity and revenue. Otherwise the units read "Unavailable" and the money still shows. That column sorts by unit, then quantity.
- **Chemical History > Purchases** rounded every price to whole dollars ($7.20 showed as $7). It now shows cents, and finer digits where the price has them; the CSV too, and its totals round like the screen.
- **Purchases also shows when each order was received** (Mason, 2027-01-01). The report still picks orders by submitted date; a Received column beside it can be sorted, and the CSV has the first and last received dates. Each purchase order line shows its own dates; lines that cannot be told apart say "See order", and an order never submitted says so. Dates come from the receiving records, which the same people could already read.
- Customer View cannot be switched on while a staff PDF is being made.

Proof: `src/lib/salesUnits.test.ts`, `src/pages/SalesReports.orderedBasis.test.tsx`, `src/pages/Reports.purchasePrices.test.tsx`, `src/lib/purchaseReceipts.test.ts`, and the browser proof `sales-reports-ordered-basis.spec.ts`.
