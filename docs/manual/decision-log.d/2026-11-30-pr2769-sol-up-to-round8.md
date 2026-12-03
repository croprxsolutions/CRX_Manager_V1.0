# PR #2769: Sol may run up to round 8

**Decision (Mason, 2026-11-30):** "keep going run up to 8x sol", typed in the #2769 session while Sol round 6 was running.

- Sol rounds 7 and 8 on #2769 (field loads and stock, slice 2.1) may run without a fresh ask, each after fixing the previous round's BLOCKER/HIGH findings.
- Round 8 is the ceiling. Any BLOCKER/HIGH still standing after round 8 goes back to Mason.
- Every other gate is unchanged: the Taha merge hold, staging-first, no live apply, and `field_batch_stock_enabled` stays off in production.
