## 2026-12-06 — PR #3239: void keeps and warns; up to three more Sol rounds

**Decision (Mason, 2026-12-06):** PR #3239 (#2179, #2273) uses option A, "keep and warn". Mason: "Job 10: A". Voiding a follow-up moves its Delivery Remainders items to the trip before it instead of deleting them; voiding a first trip still clears its items, and the activity entry warns that the order still owes them. Scheduling still never sends more than was ordered.
**Decision (Mason, in chat, 2026-12-06):** allow up to three more Sol rounds (rounds 5, 6 and 7) on PR #3239. Mason: "run up to 3x more sols".
**Why:** Sol rounds 2-4 each found a new HIGH in the void-deletes-the-list mechanism; option A removes that deletion for follow-ups.
**What this implies:** at most rounds 5-7 on #3239. If round 7 still raises a BLOCKER or HIGH, stop and ask Mason rather than patching further.
