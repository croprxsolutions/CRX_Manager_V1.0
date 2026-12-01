## 2026-12-01 — Draft price reasons: what decisions 8 + 15 do not cover

**Severity:** LOW. **Area:** Invoices. **Status:** ACCEPTED.
**Owner:** Taha (decisions 8 + 15). **Tracked:** `20270413160000_draft_price_change_needs_reason`.

- Draft price changes made before `20270413160000` were never logged; there is nothing to backfill.
- An order line's price changed on the order (`update_order_items`) has no reason and no log (Taha, 1 Dec, Q5: decision 8 is the draft invoice). The invoice then shows that order price as the booked price.
- A line an admin approved below its booked cost and that is saved back unchanged by a rep (a note edit) is judged again and asks for an admin, as it did before (the draft is rebuilt line by line, and the check cannot tell a saved-back line from a new price below cost).
- The log is readable by admins only; reps and Office see the booked price on the line, not the history.
- Accepted by Taha, 1 Dec (Sol r2 HIGH 3): billing back at the admin-approved order price needs no new approval. An order line an admin approved below cost at $30.00, raised on the draft to $40.00, can be put back to $30.00 by a rep without a new below-cost approval; the price change is still logged.
- Accepted by Taha, 1 Dec (Sol r2 HIGH 7): in the shared below-cost prompt the last request wins (existing behaviour) on the same invoice. An answer for an invoice no longer on screen now shows nothing and never retries that invoice's save (final Sol HIGH 4, fixed).
- Accepted by Taha, 2 Dec (final Sol HIGH 1): raising a draft line's quantity above what it was saved at drops its order line in the save's rebuild (the existing rule), so the line is judged against today's cost, not its kept cost: a rep can be refused a price that covers the kept cost. Lower or equal quantities keep it.
- Accepted by Taha, 2 Dec (final Sol HIGH 3): the stale check covers prices only. An older tab can still put back another field it loaded, such as a quantity (the general lost-update on drafts, which existed before).
- Accepted by Taha, 2 Dec (final Sol HIGH 5): the order-product rule (Option A) applies when a draft is edited, not when a new invoice is created through `save_invoice` with an order; a create can still add a line for a product on the order. This existed before; it is a business question for Mason (Thursday's report).
- A product already on the order cannot be added as another line on a sale's draft (Option A, decided by Taha 1 Dec; Mason told in the 2 Dec note), so a product's units on a draft are billed on its order line(s) only. A line added before this change stays as saved: its price and quantity are read-only on screen and refused by the server if changed; remove it and change the order line instead.
- An order line edited at the same moment as a draft save can be judged against one order price and logged against the other (Sol r1 MED, accepted: two saves on the same sale in the same instant).
- Pre-existing, found by Sol r1 in the re-emitted save body and not changed here: a field invoice's share allocation multiplies two cents amounts before dividing (overflow only past about $50 million), and the commission last-row remainder can go below zero when tiny profit is split five ways. 
