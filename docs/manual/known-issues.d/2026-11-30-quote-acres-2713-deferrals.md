## 2026-11-30 — Quote Builder acres check (#2713): deferred review items

**Severity:** LOW–MED. **Area:** Quote Builder auto-filled acres and the "Check the auto-filled acres" question (`QuoteBuilder.tsx`). **Status:** OPEN.
**Owner:** whoever next works the Quote Builder acres check. **Tracked:** #2713 (merged into staging), evidence comment on the PR.

Sol reviews of #2713 (rounds 8–11) raised these as non-blocking. Acres are never rewritten silently; each item is a missed or extra warning, or a PDF edge case.

- **MED: Download can use an earlier customer or tier.** On a quote opened from a customer link, if the customer lookup finishes while the acres question is open, the PDF can use the earlier customer and Tier 1 prices.
- **MED: the question does not name the section.** It lists product and acres only, so two sections with the same product cannot be told apart from the preview.
- **MED: the PDF check can block an old quote.** "Has a rate but no acres" can refuse to reprint an older line saved with a rate, quantity and total but no acres.
- **MED: Download misses copied acres on a line with no rate.** A line with auto-filled acres and no rate can print at zero quantity and $0; Save already refuses it.
- **MED: a field pick fills a line whose typed acres are 0.** Picking a field fills a line where the rep typed 0 acres, then flags it for checking.
- **MED: flags count as unsaved changes.** Changing a saved quote's field and back (A → B → A) keeps it marked unsaved, so the rep must save again before emailing.
- **LOW: the hint can name the old source.** After a field is replaced, a line filled from the first field still says "Filled from field: check".
- **LOW: Escape closes Preview too.** Escape in the acres question also closes the Preview & send window.
