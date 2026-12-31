## 2026-12-29 — Faster New Order page: follow-ups after T1.6 (rush units, old drafts, booking and stock figures, message timing)

**Severity:** HIGH, in place before this change (item 18); MED (items 1-6, 13, 25-27 and 30-32); LOW (the rest). **Area:** Orders, New Order. **Status:** OPEN.
**Owner:** unassigned. **Tracked:** T1.6 (Track 1 quote to order). Every item below is a named deferral from its reviews.
"As today" means the page did the same before this change. Two quote checks answering out of order for one product: item 23 of the quote-price note file (2026-12-24, T1.4).

1. **MED.** A rush order can't save a product packaged in another unit than it is stocked in. It is refused, today too; fixing it needs a database change.
2. **MED.** An old draft's line with a quantity and no product gives that quantity to the first product picked.
3. **MED.** A line note in an old draft can't be reached and is not saved with the order (as today).
4. **MED.** Net is rounded to hundredths, so a shortage under 0.005 shows as 0.
5. **MED.** The booking on a line is read once per customer: a booking changed meanwhile shows after a reload. Over 1,000 bookings, or draws on one booking, are not all read.
   - The banner about open bookings now waits for that longer read. If the read fails, the banner still shows, but no line or picker row is tagged.
   - A product added to a booking and saved but not yet sent is tagged too, although it can't be ordered from the booking until it is sent.
6. **MED.** The picker and the line can name different open bookings when a product is on two.
7. **LOW.** A restored draft keeps its saved tier price, unmarked; a quantity edit then moves it to today's price with no message (as today).
8. **LOW.** A quantity accepted as it is in a second unit counts as typed in the first: changing back to a product in the first unit asks nothing.
9. **LOW.** **Finish previous order** during a **Use $X** check can drop that press with no message.
10. **LOW.** The second click of a double click on a picker row can land on the page behind (quote page too).
11. **LOW.** An old tier figure can stay in the message when the same customer is picked again after their tier changed.
12. **LOW.** The message after **Use $X** calls that price a typed price.
13. **MED.** **Use $X** and a change between table and cards while it checks: Create can wait for the older check (10 seconds at most), and an out-of-date message can show after a unit is changed and changed back. After 10 seconds without an answer, a late answer can still refresh the quoted price shown. None of these changes the line's own price.
14. **LOW.** After an unanswered rush order with another unit typed, editing the quantity and putting it back counts as a changed form.
15. **LOW.** After a reload, the notice about an earlier order that went through is gone (as today).
16. **LOW.** `new-order-booking-read.spec.ts` calls the read helper, not the page.
17. **LOW.** On a line whose product has left the catalog, the reset button shows a $0.00 tier price; pressing it keeps the typed price (as today).
18. **HIGH, in place before this change.** The low-stock warning counts each line on its own, so one product on two lines can pass the free stock with no warning (as today, in the database function). The order, its prices and the stock held are right; a shortage never blocks an order. Example: 100 free, two lines of 60: no warning.
    - **What to do until it is fixed:** when one product is on two lines, add the two quantities yourself and compare them with Net.
    - **Fix:** the database function adds up a product's lines before it compares them with the free stock.
    - **Accepted as a known issue for the second release, fixed separately after it:** Taha: yes, 2026-12-30. Mason: yes, 2026-12-30 (`docs/manual/decision-log.d/2026-12-30-pr4764-sol-round6.md`).
19. **LOW.** With no tier price in the catalog, an edited price says "Edited from tier $0.00"; the picker says "No tier price".
20. **LOW.** Closing the picker from the empty page without a pick moves focus to the other Add products button.
21. **LOW.** `tests/e2e/edge-cases.spec.ts` (zero quantity) finds no quantity box on an empty new order, so it checks nothing until it adds a product first.
22. **FIXED before this page went out (Mason, 2026-12-30).** An emptied unit size box let 10 of 2.5 gal be saved as 10 Gal with no message. Now emptying clears only what is shown: the line keeps its unit, the box shows it again when it is left, and the database refuses a wrong unit. A line from an older draft with no unit goes out as the product's own unit size. **What is left:** when a rep types the stock unit over it and leaves the quantity, the line asks "Check the quantity", but Create still works. And on a product with no unit size, a unit typed by mistake can't be emptied again once the box was left; type the stock unit over it.
23. **LOW.** A changed line whose unit is typed by hand, then changed again to a product in the first unit, asks nothing the second time.
24. **LOW.** A unit size with two spaces inside gives a rush message in which both units look the same.
25. **MED.** When products or stock are loaded again and the older request fails late, its error message can still show although the page is right (as today).
26. **MED.** A restored draft shows its saved cost and profit until the line is worked out again. If the catalog cost changed meanwhile, the preview can differ from the order, whose cost the database sets (as today).
27. **MED, in place before this change.** When a second try at an unanswered order is refused, the notice says the order "was not made", and then that a refusal doesn't prove the first try failed. Fix: say only the second.
28. **LOW, tidy-up (Gemini on #4764).** The 10-second timer of a **Use $X** check is not cleared when the page is closed (`useLineNotices.tsx`). It does nothing then: no price is applied and nothing is shown.
29. **LOW, tidy-up (Gemini on #4764).** The picker looks up each row's line number with a new short array (`NewOrderPicker.tsx`, `lineOf`). Work them out once per render; `findLastIndex` needs a newer `lib` than the app's ES2020.
30. **MED, in place before this change.** The price box takes more than two decimals and the page shows a total with it, but the database refuses the order. Nothing is saved; type the price in whole cents.
31. **MED, in place before this change.** Two lines with the same product and unit, both with **Use $X** checking while the quote changes: the older answer can put the quote's earlier price on its line. The line shows the price it will save.
32. **MED, in place before this change.** New Order opened from a customer's or a delivery's page (`?customer_id=` in the address), then reloaded: the draft comes back, but a typed price goes back to the customer's list price, with no message. The page shows the price it will save.
    - **Why:** the customer in the address is applied again after the draft, as if the customer had been changed.
    - **Fix:** keep the typed prices when that customer is the draft's own (`handleCustomerChange` in `NewOrder.tsx`).
