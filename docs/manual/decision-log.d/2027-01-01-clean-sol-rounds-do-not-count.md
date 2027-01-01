## 2027-01-01 — A clean Sol round does not use up one of the five

**Decision (Mason, 2027-01-01, in chat: "Build both").** That was his answer to a report whose first item was "A clean Sol round shouldn't use up one of the five". This entry is for that item. It changes the count in the 2026-12-09 rule ("max 5 Sol rounds", `2026-12-09-luna-two-rounds-then-sol.md`), which counted every full Sol run on a new commit; the limit itself stays 5.
**Why.** The limit is there to stop a change that keeps failing review. A clean round is not a failure, but a new commit after it needs a new review, so clean rounds were using up the limit. On #4828 two of five rounds had a serious finding and on #4834 three of five, and both still needed Mason's OK for a sixth.
**What this forbids/implies:**

- A Sol round counts unless it ended clean. One that was blocked, timed out, could not be read, or has no recorded verdict still counts, and so does every round recorded before this change.
- A commit reviewed more than once follows its newest run: clean does not count, anything else does.
- The sixth counted round still refuses until Mason decides.
- Nothing else moves: Sol must still be clean on the version that lands, and the `AGENTS.md` stop for a mechanism that keeps drawing serious findings still counts every round.
