## 2026-12-24 — Quote-price note follow-ups after T1.4 (failed quote email, Use timing, legacy quotes, the report that is not built yet)

**Severity:** MED (items 1-9 and 12-14); LOW (the rest). **Area:** New Order, Order detail, chemical-sale invoices, quotes. **Status:** OPEN.
**Owner:** unassigned (item 1 needs Mason's decision or a send-confirmed mark on quote versions; item 12 needs Mason's two rule answers). **Tracked:** T1.4 (Track 2 December close), Sol rounds 1-2 (Sol round 2 clean on `a0bef003d`; every item below is a named deferral).

The quote-price note is a hint on the screen. It never blocks a save and never changes a price by itself: a price changes only when a person presses **Use $X**, and that press checks the quote again first. Nothing is recorded about a difference yet (item 12).

### From this change

1. **MED — raised in both Sol rounds — A quote version whose email failed still counts as sent.** The quote screen freezes a version before the email goes out, and `email_log` cannot say which version an email carried, so `get_quote_price_for_line` cannot tell a delivered version from one whose send failed or was abandoned (`20270502230000_quote_price_lookup.sql` around line 200). The note can then show, and Use can apply, a price the customer never received. The person who sent the quote saw the failure; the person entering the sale does not. Until quote versions carry a send-confirmed mark: re-send the quote, or ignore the note. Because Sol raised this twice and Use can put that price on a bill, this one needs Mason's recorded decision (accept as a known limit of a hint, or fix first) before the live release.
2. **MED — Saving while Use is still checking saves the price that is in the field.** The pending Use answer is dropped without a message once the save starts (`QuotePriceNote.tsx` around line 53). What saves is what the screen showed at the click, but the person may think Use applied.
3. **MED — A line changed and changed back before Use returns still takes the answer.** If the customer, unit and price are the same again when the answer lands, it is applied (`QuotePriceNote.tsx` around line 56). It is the line and the price the person pressed on, so this was accepted in review.
4. **MED — Two lines for the same product and unit can show an older answer.** They share one lookup, so if their Use checks return out of order the older reply can replace the newer quote price shown on both notes (`useQuotePrices.ts` around line 38). Display only: pressing Use checks again.
5. **MED — Two Use presses on different New Order lines that finish at the same moment can lose one.** Both updates start from the same list of lines, so the second can overwrite the first line's accepted price with its old one (`NewOrder.tsx` around line 564). The first line visibly keeps its old price; pressing Use again fixes it.
6. **MED — An invoice line can keep an old "may be compared" result for a moment.** Returning an invoice's lines to a set that was checked before can reuse the earlier split-payer check while the new one is running or after it fails (`useQuotePrices.ts` around line 101), leaving Use available without a current check of the order. Use still checks the quote itself again.
7. **MED — A typed price below one cent can be compared as $0.** A tiny positive number that JavaScript prints in scientific notation is read as zero dollars by the note (`quotePriceScreens.ts` around line 22). Display only; the save path is unchanged.
8. **MED — A line made from an old quote can show no note.** When an order line points to a quote whose sent copy has no line identifiers (quotes sent before those existed), or to a quote line that was sent as a different product, the lookup answers nothing, even if that quote has one clear line for the product or another open quote has it (`20270502230000_quote_price_lookup.sql` around line 212). Deliberate: a line's own quote is its only baseline, and no note is safer than a guessed one. Re-sending the quote gives it identifiers.
9. **MED — A quote revised after Use but before the save is not caught.** Use checks the quote at the press. If the quote changes after that and before the sale is saved, the sale saves at the checked price with no notice (`QuotePriceNote.tsx` around line 58). There is no server-side check of the price against the quote; that belongs with item 12.
10. **LOW — An error line under the note can follow a line to a new customer or unit** when the price stays the same (`QuotePriceNote.tsx` around line 105).
11. **LOW — A failed lookup can log "[object Object]"** instead of the error's message (`useQuotePrices.ts` around line 8).
12. **MED — Not built yet: recording a difference, asking for a reason, and the Price Mismatches report.** This change ships the note only. The record, the reason prompt at save and the report need two business rules first: which document is "the sale" once an order line is invoiced, and whose quote a split-bill payer's invoice is compared with. Until then the note says nothing on a split-bill payer's invoice.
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
