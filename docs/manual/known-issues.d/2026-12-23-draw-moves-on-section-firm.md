## 2026-12-23 — Making a later pass Firm by section can move an earlier draw onto it

**Severity:** HIGH (held amounts per pass come out swapped). **Area:** Bookings / Inventory holds. **Status:** ACCEPTED (Taha, 2026-12-23, for T1.1).
**Owner:** unassigned (after Jan 1).

Say a booking has the same product in an April pass and a June pass, both Maybe. The April line goes Firm and 4 of its
10 are drawn, so April holds 6. If the rep then revises and sets the whole June section to Firm, Save rebuilds the
holds and charges the earlier draw to the latest-dated Firm line first. That gives 10 held for April and 6 for June,
not 6 and 10. Staging does the same today when sections change level. T1.1's line chips refuse that same move
(`LINE_DRAW_WOULD_MOVE`), so the chips add no new way in. One other way exists: a save that changes the booking's
customer puts every line back at its section's level, also a line that was already drawn from and had its own
level, and the holds are then rebuilt by sections alone, as staging does for that booking. Sol raised it in T1.1
review r5 (HIGH 3). Fix it together with the rollover pass-order issue: charge a draw to the line it came off, or
have Save refuse a section change that would move one.
