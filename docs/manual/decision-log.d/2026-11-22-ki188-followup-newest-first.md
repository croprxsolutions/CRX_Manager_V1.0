## 2026-11-22 — KI-188 (#2179): follow-up deliveries are undone newest first
**Decision (Mason, 2026-11-22, via the bug captain: "Cancel newest first").** A delivery in a follow-up chain may be cancelled or voided only when no later delivery in that chain is still live (not cancelled, voided or deleted). The check walks the whole chain, not one level. The refusal tells staff to cancel or void the newer trip first. Remainder rows go back on the Delivery Remainders queue only in that clean case. Taken at the review-round cap (Astra round 3: 57 findings, 3 BLOCKER) instead of parking the issue; the next review counts as round 1 on this simpler mechanism.

**Built, not yet live (2026-12-06):** reconfirmed by Mason on 2026-12-06 and built into `20270419200200_restore_followup_delivery_remainders.sql` with the #2179/#2273 remainder fix (the separate KI-188 draft was stood down). The refusal is `FOLLOWUP_STILL_OPEN: cancel or void the newer follow-up delivery <number> first`.

## 2026-12-06 — #2179/#2273: unsure short items stay on Delivery Remainders
**Decision (Mason, 2026-12-06, in the job 10 session: "Yes, keep them listed").** When the app is not sure a short item is still owed (another load covers it for now, or a later change shrank the order), the Delivery Remainders queue keeps it listed rather than trimming it. The list can show more than is really owed; scheduling re-checks each line and never sends more than was ordered. Rows leave the queue only when scheduled or when certainly dead (order closed, product changed).

## 2026-12-06: void keeps and warns (Mason, option A)

Voiding a follow-up moves its Delivery Remainders items to the trip before it rather than deleting them; voiding a first trip still clears its items and the activity entry warns that the order still owes them. Chosen after Sol rounds 2-4 kept finding lost-item cases in the deletion path. Built, not yet live.
