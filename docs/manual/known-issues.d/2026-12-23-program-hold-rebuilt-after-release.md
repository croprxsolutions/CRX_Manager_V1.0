## 2026-12-23 — A crop-program hold an admin released comes back on the next save or line-level change

**Severity:** HIGH (stock shown as set aside that the office freed). **Area:** Bookings / Inventory holds. **Status:** ACCEPTED (Taha, 2026-12-23, for T1.1).
**Owner:** unassigned (after Jan 1).

An admin can release one product's crop-program hold on a booking from Inventory. The next save of that booking
rebuilds all of its program holds from its Firm lines, so the released hold comes back and Inventory shows the stock
set aside again, with no message. This is how `save_quote` works on staging today. T1.1's Firm / Maybe / Just quoting
per line (`set_quote_line_levels`) rebuilds holds the same way, so a level change on one product can also bring back
another product's released hold. Sol raised it in T1.1 reviews r2 (HIGH 7), r3 (HIGH 3) and r4 (HIGH 3). Fix both
writers together: either remember a released hold and leave it released, or rebuild only the changed products.
