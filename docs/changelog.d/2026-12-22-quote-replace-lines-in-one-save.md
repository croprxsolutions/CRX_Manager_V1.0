## 2026-12-22 — replacing a product's lines on a saved quote saves in one go (database; not applied)

- Before: removing a saved line and adding two or more lines of the same product in one save (copying a section does
  this) was refused with `QUOTE_ITEM_AMBIGUOUS_COST`, and reloading did not help. It stopped Mason on 2026-12-20.
- Now `save_quote` saves them as new lines. Each records the higher of the removed line's cost and today's cost
  (Mason, 2026-12-22), so a swap never lowers a line's recorded unit cost. The quote page now shows an admin the recorded costs after an auto-save too, as it does after Save.
- Still refused: an out-of-date screen, and swapping out a line that is already on an order (the message says to keep
  that line and change it). A swapped line on a sent quote needs the quote sent again before Accept, as today.
- The proof also passes with PR #4341's migration (no-cost items) applied before or after this one.
- Migration `20270430140000_quote_replace_lines_in_one_save`; proof `prove-quote-replace-lines-real-schema.mjs`.
