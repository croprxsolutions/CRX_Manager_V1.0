## 2026-12-23 — Firm / Maybe / Just quoting per quote line, without a re-send (database; not applied)

- Before: a booking's level was set per section, so committing to 4 of 8 products meant splitting the section or
  revising the quote.
- Now each line can be Firm, Maybe or Just quoting on a sent quote, one tap, with no re-send and no price change.
  Only Firm lines hold stock; moving a line to Maybe releases its hold. A line already ordered from keeps its level,
  and a change that would move what is already ordered onto another line is refused.
  The Purchasing plan and the Firm-first draw order follow the line's level. Roll over gives next season's lines
  their section's level; set lines again once the new booking has been sent. A booking with a line set apart
  from its section does not roll over: move that line to its own section, or match its section, first.
  A booking with any Firm line is no longer expired by the nightly sweep. Only an admin or the booking's saved rep
  changes levels. The short-stock note uses the warehouse's own balance (prebooked orders count, expired holds don't).
  A save that changes the booking's customer puts every line back at its section's level before holds are rebuilt,
  so the new grower gets no hold from a line's old level; the customer-change note on the quote says so. While a
  line with its own level already has an order or job, the customer cannot change (make a new booking for the
  other customer). After a rollover, the old booking's line levels are locked until the new booking has been sent.
- Migration `20270502100000_quote_line_level`; proof `prove-quote-line-level-real-schema.mjs`.
