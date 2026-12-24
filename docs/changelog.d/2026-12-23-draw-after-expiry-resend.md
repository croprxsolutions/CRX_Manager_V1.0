## 2026-12-23 — After a quote expires, a changed price must be updated and re-sent before an order is made from it (database; not applied)

- Before: an order made from a booking always used the quoted price, however late, even when the catalog price had
  moved, and an expired quote could be re-sent at its old prices.
- Now the quoted price holds until the quote's expiry date (that day included). After it, while a line still to order
  has a different catalog price for the quote's tier, Convert and Create order stop, and so does sending the quote
  again at the old prices. The message names the product and both prices; "Use today's prices", save and send
  clears it (Mason, 2026-10-14). An unchanged price orders as before.
- Saving is not sending: after the expiry date, a line whose price was changed and saved but not sent again also
  stops Convert and Create order ("...'s price was changed after it was last sent"), even when the saved price is
  today's price. Sending the quote again clears it, and that message asks only for the re-send.
- Create order bills Firm lines first, then Maybe, then Just quoting, then the order of the page. Before, it
  followed the page only, so a Maybe line placed above a Firm line of the same product was billed first.
- One answer for "what is left on each line": the order, the after-expiry check and the Create order screen now read
  the same per-line figures, so they agree after an order is voided and to the cent. The check no longer stops an
  order over a line that is already billed in full, and no longer misses the line that is actually left.
- Extra quantity "at the booked price" (more than is left on the booking) takes the price of the line the order
  finishes on: the last line, in billing order, that still had units. Before, it took the last line on the page,
  which could be a line already ordered in full at a different price. The Create order screen shows the same price.
- A spray job's reserved gallons come off the lines of the job's own pass first; only what does not fit there comes
  off the first lines as before. Before, a job on a Maybe pass used up the grower's Firm line, so the Firm quantity
  was billed at the Maybe price.
- "Use today's prices" now says how many lines have no catalog price and kept their price, instead of saying the
  prices already match.
- A signed-in user who inserts an order row directly gets the same refusal message, not a permission error.
- The same check runs when an existing order row is moved onto another quote. Changing anything else on an order
  (its status, its notes) is not checked again.
- Create order screen: after the database refuses an order, the refusal stays on screen while lines are ticked or
  changed (the refusal is about the quote, not the ticks); opening the screen again reads the booking afresh.
- An order line made with Create order keeps its pass name, rate and notes, as Convert's lines do.
- Migration `20270502220000_booking_draw_price_after_expiry`; proof `prove-booking-draw-after-expiry-real-schema.mjs`.
