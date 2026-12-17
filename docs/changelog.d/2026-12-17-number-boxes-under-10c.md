## 2026-12-17 - Prices and quantities that start with "0.0" are kept as typed (screens only, no database change)

Mason's QA on 16 December found it on the quote screen; the other boxes built the same way are fixed here.

- **New Order:** typing $0.09 no longer turns into $9, and a quantity of 0.05 no longer turns into 5.
- **Same fix:** products added to an order, returns, blend recipes, manual blend tickets, bulk PO import and commission split percentages.
- A test now fails if a new number box is built the old way.
