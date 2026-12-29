## 2026-12-24 — Quote-price note follow-ups after T1.4 (failed quote email, Use timing, legacy quotes, the report that is not built yet)

**Severity:** MED (items 1-9 and 12-14); LOW (the rest). **Area:** New Order, Order detail, chemical-sale invoices, quotes. **Status:** OPEN.
**Owner:** unassigned (item 1 is a known issue for the 29 Dec release, its fix follows it; item 12 needs Mason's two rule answers). **Tracked:** T1.4 (Track 2 December close), Sol rounds 1-2 (Sol round 2 clean on `a0bef003d`; every item below is a named deferral).

The quote-price note is a hint on the screen. It never blocks a save and never changes a price by itself: a price changes only when a person presses **Use $X**, and that press checks the quote again first. Nothing is recorded about a difference yet (item 12).

### From this change

1. **MED — raised in both Sol rounds — A quote version whose email failed still counts as sent.** The quote screen freezes a version before the email goes out, and `email_log` cannot say which version an email carried, so `get_quote_price_for_line` cannot tell a delivered version from one whose send failed or was abandoned (`20270502230000_quote_price_lookup.sql` around line 200). The note can then show, and Use can apply, a price the customer never received. The person who sent the quote saw the failure; the person entering the sale does not. Until quote versions carry a send-confirmed mark: re-send the quote, or ignore the note. Decision recorded 24 Dec by Taha: known issue for the 29 Dec release; the fix, a send-confirmed mark on quote versions, follows the release.
2. **MED — Saving while Use is still checking saves the price that is in the field.** The pending Use answer is dropped without a message once the save starts (`QuotePriceNote.tsx` around line 53). What saves is what the screen showed at the click, but the person may think Use applied.
3. **MED — A line changed and changed back before Use returns still takes the answer.** If the customer, unit and price are the same again when the answer lands, it is applied (`QuotePriceNote.tsx` around line 56). It is the line and the price the person pressed on, so this was accepted in review. **Fixed** by the T1.4 follow-ups change: any change of the line after the press cancels it, even if the line changes back.
4. **MED — Two lines for the same product and unit can show an older answer.** They share one lookup, so if their Use checks return out of order the older reply can replace the newer quote price shown on both notes (`useQuotePrices.ts` around line 38). Display only: pressing Use checks again. **Fixed** by the T1.4 follow-ups change: the newest request for a line wins.
5. **MED — Two Use presses on different New Order lines that finish at the same moment can lose one.** Both updates start from the same list of lines, so the second can overwrite the first line's accepted price with its old one (`NewOrder.tsx` around line 564). The first line visibly keeps its old price; pressing Use again fixes it. **Fixed** by the T1.4 follow-ups change: each price is written onto the latest list of lines.
6. **MED — An invoice line can keep an old "may be compared" result for a moment.** Returning an invoice's lines to a set that was checked before can reuse the earlier split-payer check while the new one is running or after it fails (`useQuotePrices.ts` around line 101), leaving Use available without a current check of the order. Use still checks the quote itself again. **Fixed** by the T1.4 follow-ups change: while the check for the current lines is running or has failed, those lines show no note and no Use.
7. **MED — A typed price below one cent can be compared as $0.** A tiny positive number that JavaScript prints in scientific notation is read as zero dollars by the note (`quotePriceScreens.ts` around line 22). Display only; the save path is unchanged. **Fixed** by the T1.4 follow-ups change: a typed price that is not exactly whole cents gets no note.
8. **MED — A line made from an old quote can show no note.** When an order line points to a quote whose sent copy has no line identifiers (quotes sent before those existed), or to a quote line that was sent as a different product, the lookup answers nothing, even if that quote has one clear line for the product or another open quote has it (`20270502230000_quote_price_lookup.sql` around line 212). Deliberate: a line's own quote is its only baseline, and no note is safer than a guessed one. Re-sending the quote gives it identifiers.
9. **MED — A quote revised after Use but before the save is not caught.** Use checks the quote at the press. If the quote changes after that and before the sale is saved, the sale saves at the checked price with no notice (`QuotePriceNote.tsx` around line 58). There is no server-side check of the price against the quote; that belongs with item 12.
10. **LOW — An error line under the note can follow a line to a new customer or unit** when the price stays the same (`QuotePriceNote.tsx` around line 105). **Fixed** by the T1.4 follow-ups change: the line goes when the line's customer, product, unit or quote line changes.
11. **LOW — A failed lookup can log "[object Object]"** instead of the error's message (`useQuotePrices.ts` around line 8). **Fixed** by the T1.4 follow-ups change: the log now carries the error's message and code.
12. **BUILT, NOT APPLIED (28 Dec 2026): the reason prompt and the Price Mismatches report** (`20270502310000_price_mismatch_report.sql`). It lists only what was finally invoiced, and on a split bill only the invoice to the order's own customer. Only an admin can open it. Known limits:
    - Orders saved before it is applied are not listed, unless a line is added, or its price, product or unit is changed, afterwards. The quoted price is then read as it stands that day, also on an order made from a quote or booking.
    - If a customer takes more than they booked through Draw from booking, the extra goes on its own order, at today's price or the booked price, whichever the rep picks. The report compares it with the customer's newest quote or booking open at that moment, which can be the same booking. So extra units sold at today's price can show up as a mismatch even though nothing is wrong. Nothing is compared if that quote or booking has expired, or carries two prices for the product.
    - A return after billing does not lower the quantity shown.
    - An invoice line with no order behind it, or for a different product than its order line, is not compared.
    - The reason is asked only where the quoted-price note shows. It is not asked on Quick Delivery, on rush orders, in Draw from booking, on a bulk order import, or when Office enters the order, so those lines are listed with no reason. An invoice asks for its own reason.
    - A typed reason is lost if the page is reloaded or closed before it is saved. A failed save of the reasons is tried three times; if it still fails, or the database keeps fewer than were sent, the screen says "Order saved. The price reasons didn't save." The order screen has no place to add a reason later without changing the price.
    - With no lines to show, the report says every line matched its quote or had none; that also covers the lines it cannot compare. Lines billed on the same day are not in entry order.
13. **MED — Quotes last sent before 27 Oct 2026 give no note until they are sent again.** Their sent copies do not carry what the lookup needs.
14. **MED — The note rows are not yet checked on a real screen at phone and iPad widths.** Done on staging after the merge. Layout only; the logic is covered by tests.
15. **LOW — A screen left open while a quote is re-sent shows the old note** until the next edit starts or the page reloads. Use checks again, so the old price cannot be applied.
16. **LOW — Use applies a fresh answer at the same price even when it now comes from a different quote line.** It is a price the customer is quoted now.
17. **LOW — On an invoice the notes can blink** while the split-payer check runs again after a reload.
18. **LOW — Office logins see no note on invoice lines.** Open question whether they should.
19. **LOW — Check live before applying `20270502230000`.** Its column and function pins come from a local schema replay. If live differs, the preflight refuses and nothing changes.

### Already there before this change (Sol's list)

20. **A quantity typed on an invoice while Save is running is discarded.** Quantity stays editable during the save, and the page then reloads the saved version (`InvoiceDetail.tsx` around lines 1598, 2992 and 3082).
21. **A price typed on an invoice while Save is running is discarded** the same way (`InvoiceDetail.tsx` around line 3094).
22. **A line added in Order detail takes the product's package size as its unit** and has no unit field to correct it, so a 2.5-gallon pack of a product stocked by the gallon can fail the stock-unit check (`OrderDetail.tsx` around line 746).

### From the follow-ups change (its own outside review, clean on `7f084488d`, and its reviewer's notes)

23. **MED — An older Use answer can still be applied to its own line after a newer one for the same product and unit.** Item 4's fix makes the newest answer win on what the notes SHOW. Each Use press still gets its own answer back, so if two presses on two lines of the same product straddle a quote revision, the older press can apply the price the quote had when it was checked (`useQuotePrices.ts` around line 85). It is a price that was on the sent quote at that check; item 9 is the same limit seen from the save side. Named deferral: fix with item 9.
24. **LOW — A "couldn't check" line can come back** when the customer is switched away and back at the same line price, until the new lookup finishes (`QuotePriceNote.tsx` around line 111).
25. **LOW — A lookup error's code can lose its digits in production telemetry**, because item 11's fix puts the code inside the message text (`useQuotePrices.ts` around line 11).
26. **LOW — Other New Order list writers still start from the list as it was** (add a blank line, remove a line, pick a product: `NewOrder.tsx`). No practical race found; item 5's fix covers the Use path only.
27. **LOW — The counter that orders lookup answers is never cleared** for the page's life (`useQuotePrices.ts`): one integer per product, unit and quote line.
28. **LOW — A Use press dropped because its invoice lines are being checked again is dropped without a message.** The button comes back when the check answers.

Already there before the follow-ups change (its outside review's list, not in items 1-22):

29. **MED — Changing a line while Use is checking leaves the new line's Use button disabled** until the old check finishes (`QuotePriceNote.tsx` around line 102).
30. **LOW — After a refused retry on New Order the banner can say the order was never made** when the first request may already have made it (`NewOrder.tsx` around line 1112).
