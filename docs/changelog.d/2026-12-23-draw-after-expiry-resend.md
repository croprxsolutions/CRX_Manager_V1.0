## 2026-12-23 — After a quote expires, a changed price must be updated and re-sent before an order is made from it (database; not applied)

- Before: an order made from a booking always used the quoted price, however late, even when the catalog price had
  moved, and an expired quote could be re-sent at its old prices.
- Now the quoted price holds until the quote's expiry date (that day included). After it, while a line still to order
  has a different catalog price for the quote's tier, Convert and Create order stop, and so does sending the quote
  again at the old prices. The message names the product and both prices; "Use today's prices", save and send
  clears it (Mason, 2026-10-14). An unchanged price orders as before.
- What keeps its price after the expiry date, with no re-send (Mason, 2026-12-25): a line on a Firm pass, and a line
  on a pass with a scheduled spray job. The pass must have been Firm, or have had its job, by the expiry date (that day
  included), and the line must still be on that pass, at the price last sent, for the customer it was sent to. A completed job counts; a cancelled or
  deleted one does not: the same jobs that already lock a pass's prices. "Use today's prices" leaves those lines alone
  and says how many.
- The kept price is for the quantity last sent (Mason, 2026-12-29). A line raised above it after the date, or raised in
  date and never sent, stops the order, Convert and the next send while today's price is another. The message names
  the quantity sent and what to set the line back to; when more than that is already ordered or on a job, it names
  that figure. The rest is then ordered at today's price: Create order puts it on its separate order. When nothing of
  the quantity sent is left to order, the rest goes on a new line and the quote is sent. A pass with a job is locked, so
  the message says to put the rest on a new quote, or to cancel that job first. Example: 10 sent
  at $12, 100 wanted, today $15: 10 at $12 and 90 at $15, $1,470 together. "Use today's prices" leaves such a line alone.
  Those are two orders, so when customers share the bill, the split is set on both, as for any extra quantity.
- Schedule job follows the same rules after the expiry date, for the lines on its pass (Mason, 2026-12-28). A moved price
  is updated and sent first; a Firm line keeps its price for the quantity last sent. A job takes the whole line, so what
  is already ordered from it counts, and the message says to lower the line or use a new pass. A job scheduled by the expiry date, a price
  that has not moved, and a quote in date go as before.
- The nightly job no longer closes a sent booking that has such a Firm line. It used to close every booking past its
  date with nothing ordered, no live spray job and not planned, which would have ended the Firm price the next
  morning. The booking now stays open until it is ordered or closed by hand, with its stock reserved as for a
  part-ordered booking (each hold keeps its own end date), and its rep gets
  the "Booking past its date" alert once. A booking with no such line still closes overnight.
- Each version sent now records which pass each line was on, so a line moved onto a Firm pass later does not take the
  Firm rule with it, and a Firm pass that is renamed or moved keeps it.
- The check is for the lines an order takes. Create order stops only when the order takes a line whose price has
  moved, so the Firm lines can be ordered while another line waits for its re-send. Convert takes every line, so
  every line is checked.
- After the expiry date, extra quantity (more than is left on the booking) is not sold at a booked price that is no
  longer today's; today's price is offered.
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
- Extra quantity at "today's price": the order is made at the price the Create order screen showed. If the catalog
  price changed while the screen was open, nothing is ordered, the message names the product and the new price, and
  the screen reads the prices again with the ticks and quantities kept. Before, the order was billed at the new
  price without a word. On purpose, a request that asks for today's price without the price shown (a Create order
  screen left open from before this change) is still billed at today's price unchecked, so a tab open across the
  deploy keeps working.
- The after-expiry rule is for sent and revised quotes. A quote that is already accepted converts as before (this
  matters for old accepted quotes that never got an order: they can be neither edited nor sent).
- An old sent version that does not record which line was sent at which price (the same product on two lines, or a
  different number of lines) does not count as "sent at this price" in the after-expiry check: the quote is sent
  again first. Create order and Convert already refused such a version through the sent-price check; the
  after-expiry check now uses the same rule, so it cannot pass what that check refuses.
- When the expiry date picked for the quote has passed, the refusals say so and where to change it ("Expires": a
  later date or the season end), and the date field says the same before the send is tried.
- Create order screen: quantities are the database's own, never rounded (a delivery can leave 0.875 to order; the
  screen showed 0.88, which could not be ordered, and a total 50 cents off). A booking with more than 1,000 lines
  is read in full or the screen does not open. A quantity that takes lines at two prices shows each part at its
  price. Cancel after a refusal no longer keeps the quantities; "Re-send the quote first" does.
- An order made from a booking sends its credit-limit notice to the admins even when the rep has moved to another
  quote; an order that finishes late no longer closes a Create order screen opened after it.
- "Use today's prices": a price read that comes back after a newer edit, or after a newer click, is dropped.
- Email to grower: when the email does not go after the version was recorded, the quote shows a message that stays
  ("recorded as sent, but the email did NOT go") with a button to send it again. When no answer came back (from the
  email, or from recording the version) it says "we could not confirm the email went" instead. The order of the steps itself is
  unchanged; see `docs/manual/known-issues.d/2026-12-24-quote-recorded-sent-before-email.md`.
- The after-expiry refusal on an order names the product, its prices and the expiry date only for people who can
  read the quote (admins and sales reps); anyone else gets the same refusal with "This quote has expired and its
  prices must be re-sent. Ask the office."
- An order linked to a quote waits for a save of that quote in progress and is checked against what was saved, and
  every new sent version, whoever records it, now meets the "update to today's prices first" rule, not only the
  Send button. The version stored must also carry the prices saved on the quote for every line still to order.
  Changes to or removal of a version by the server key stay outside this rule, as before.
- Accepting an expired quote is checked at the tier it is saved with.
- What booking an order was made from, and for which customer, is set when the order is made and stays as it
  is, like the internal id of an order or quote. No screen changes. Notes, dates, planned and
  the rest of the order header are edited as before. After the expiry date a line keeps its price only for the
  customer it was sent to, on the order as well as on the quote.
- Only Create order marks an order as a booking order. No screen changes. A Firm line whose quantity is zero no longer keeps an expired booking, and its stock, open.
- Rolling back: roll the app back before the database (the new screen needs the new database functions). The
  rollback script refuses unless every function and trigger it removes is the one this migration made.
- Migration `20270503010000_booking_draw_price_after_expiry`; proof `prove-booking-draw-after-expiry-real-schema.mjs`.
