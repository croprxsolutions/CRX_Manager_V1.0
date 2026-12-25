## 2026-12-24 — The Purchasing plan and the holds charge an order to different lines of a booking

**Severity:** HIGH as raised in review (the plan can show up to the ordered quantity too much). **Area:** Purchasing plan / Bookings. **Status:** PROPOSED (not accepted; awaiting Taha).
**Owner:** unassigned.

When part of a booking's product has already been ordered, two readers decide which line that order came off, and
they decide differently. Holds take it from the Firm lines first. The Purchasing plan takes it from the Maybe lines
first, a deliberate "conservative" buying estimate that is on staging today. So after a level change on a product
that has an order, the plan can show up to the ordered quantity more than is really still needed. Example: two
10-gal lines of one product, 4 gal ordered. Holds keep 6 on the Firm line; with the other line at Maybe the plan
shows 10 Firm plus the 4 on order. Staging reaches this today by Revise + Save of a section's level; T1.1's line
chip (`set_quote_line_levels`) is a second way in. No stock or money moves: only the plan's numbers are high.
Sol raised it in T1.1 review r7 (HIGH 2). Fix: one rule for which line an order came off, used by every reader.
