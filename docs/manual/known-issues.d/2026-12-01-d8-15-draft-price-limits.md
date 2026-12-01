## 2026-12-01 — Draft price reasons: what decisions 8 + 15 do not cover

**Severity:** LOW. **Area:** Invoices. **Status:** ACCEPTED.
**Owner:** Taha (decisions 8 + 15). **Tracked:** `20270410170000_draft_price_change_needs_reason`.

- Draft price changes made before `20270410170000` were never logged; there is nothing to backfill.
- An order line's price changed on the order (`update_order_items`) has no reason and no log (Taha, 1 Dec, Q5: decision 8 is the draft invoice). The invoice then shows that order price as the booked price.
- A line an admin approved below its booked cost and that is saved back unchanged by a rep (a note edit) is judged again and asks for an admin, as it did before (the draft is rebuilt line by line, and the check cannot tell a saved-back line from a new price below cost).
- The log is readable by admins only; reps and Office see the booked price on the line, not the history.
