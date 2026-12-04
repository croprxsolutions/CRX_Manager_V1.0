## 2026-12-04 — A rolled-over booking's Firm remainder can follow display order, not the draw

**Severity:** HIGH (Sol). **Area:** Bookings / stock holds. **Status:** ACCEPTED until the B7 close-prompt PR lands (Mon 7 – Wed 9 Dec; Taha, accepted 2026-12-04). **Owner:** Taha. **Tracked:** #2770 item 4 follow-up.

Roll over (20270416200000) keeps the undrawn remainder of each line. Order draws are recorded per product, not per line, so the rollover takes each product's draws off its lines in document order (the 2026-06-10 remainder rule). Take a product booked first in a Maybe section and then in a Firm section. A draw meant for the Firm commitment comes off the Maybe line first. The rolled-over Firm section then keeps more than is really left, and once sent it can hold that extra.

**Workaround:** before sending a rolled-over booking whose source had draws, check the Firm quantities against what the grower still needs.
