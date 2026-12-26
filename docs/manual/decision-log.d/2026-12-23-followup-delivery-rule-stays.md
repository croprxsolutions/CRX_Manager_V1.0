## 2026-12-23 — Follow-up deliveries: no new check on the original delivery

**Decision (Mason, 2026-12-23):** "Leave it as is", to whether the app should refuse a follow-up delivery unless its original delivery is still live and completed (#4662).
**Why:** voiding a delivery already clears what it still owed, a delivery cannot be voided while its follow-up is open, and a read-only check of production found no leftover rows. The check would only add another block for the office.
**What this forbids/implies:** do not build that refusal, including from the old plan on `claude/lane-c3-completion-lock-order`, without a new decision. Case 5 of `scripts/smoke/prove-one-lock-order-real-schema.mjs` records today's behavior on purpose.
