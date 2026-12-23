## 2026-12-24 — A section made Firm on the old booking after a rollover is not seen by the new booking's first Send

**Severity:** HIGH as raised in review (a Firm commitment's hold can be let go at close). **Area:** Bookings / Rollover. **Status:** PROPOSED (not accepted; awaiting Taha).
**Owner:** unassigned.

A rollover records what was Firm on the old booking at the moment of the copy, and the new booking's first Send
checks only that record. If a rep revises the OLD booking afterwards and saves a section as Firm, the first Send
does not see it: the new booking sends at its copied level, and closing the old booking then releases that hold
with no matching Firm on the new one. T1.1 blocks the line-chip way in: `set_quote_line_levels` refuses to make a
line Firm on a booking whose rolled-over booking is not sent yet (`ROLLOVER_SOURCE_FIRM_AFTER_SEND`). The
Revise + Save way, which staging has today, remains. Sol raised it in T1.1 review r7 (HIGH 4). Fix: the first Send
reads the old booking's Firm quantities again instead of trusting the copy-time record.
