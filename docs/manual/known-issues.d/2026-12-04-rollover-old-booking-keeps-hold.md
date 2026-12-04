## 2026-12-04 — A rolled-over booking's old season keeps its hold after the new one is sent

**Severity:** HIGH (Sol). **Area:** Bookings / stock holds. **Status:** ACCEPTED until the B7 close prompt lands (Taha, 2026-12-04; that PR is planned for 7–9 Dec, design first). **Owner:** Taha. **Tracked:** #2770 item 4 follow-up.

Since roll over keeps each section's level (20270416170000), a rolled-over open Firm booking holds its remainder once the new one is sent. The old booking keeps its own Firm hold at last season's need dates, as rule 9 says ("the old booking stays open and counted until the new one is sent"). Phase B B7 says the rep then confirms closing the old remainder, but that prompt is not built yet. Until it is, both bookings can count toward holds and purchasing until the old hold expires (14 days after last season's need date) or someone closes it. Nothing is billed twice.

**Workaround:** after rolling over an open Firm booking and sending the new one, close the old booking's remainder by hand (Close short on the old booking).

A finished booking (accepted, closed, expired) rolls over blank, so it is not affected.
