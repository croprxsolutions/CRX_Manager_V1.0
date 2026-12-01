## 2026-12-01 — Draft price reasons: what decisions 8 + 15 do not cover

**Severity:** LOW. **Area:** Invoices. **Status:** ACCEPTED.
**Owner:** Taha (decisions 8 + 15). **Tracked:** `20270412150000_draft_price_change_needs_reason`.

- Draft price changes made before `20270412150000` were never logged; there is nothing to backfill.
- An order line's price changed on the order (`update_order_items`) has no reason and no log (Taha, 1 Dec, Q5: decision 8 is the draft invoice). The invoice then shows that order price as the booked price.
- A line an admin approved below its booked cost and that is saved back unchanged by a rep (a note edit) is judged again and asks for an admin, as it did before (the draft is rebuilt line by line, and the check cannot tell a saved-back line from a new price below cost).
- The log is readable by admins only; reps and Office see the booked price on the line, not the history.
- `save_invoice` takes the invoice row lock to note the saved prices before its own scope check, so a rep's refused save of another rep's invoice can make an allowed save of it wait a moment (Sol r1 MED, accepted: nothing is written).
- An order line edited at the same moment as a draft save can be judged against one order price and logged against the other (Sol r1 MED, accepted: two saves on the same sale in the same instant).
- Pre-existing, found by Sol r1 in the re-emitted save body and not changed here: a field invoice's share allocation multiplies two cents amounts before dividing (overflow only past about $50 million), and the commission last-row remainder can go below zero when tiny profit is split five ways. The below-cost prompt can be dismissed by an older save's late answer.
