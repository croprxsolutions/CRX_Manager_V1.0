## 2026-12-17 - Prices and quantities are kept as typed (screens only, no database change)

Mason's QA on 16 December found it on the quote screen; the other boxes built the same way are fixed here.

- **New Order:** typing $0.09 no longer turns into $9, and a quantity of 0.05 no longer turns into 5.
- **Field application invoice:** a price typed in the product table is kept as typed. The box rewrote the first key as "1.00", so $12.50 saved as $1.00. A third decimal is still refused.
- **Same fix:** products added to an order, returns, blend recipes, manual blend tickets, bulk PO import and commission split percentages.
- **Bulk PO import quantity:** a half-typed quantity such as "2e" no longer quietly keeps the old 2. The line goes blank, shows "Enter a quantity greater than zero", and that PO cannot import until a real quantity is typed.
- A test now fails if a new number box is built the old way.
