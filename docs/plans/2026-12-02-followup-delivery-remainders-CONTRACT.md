# Follow-up delivery remainder contract

> **Superseded in part on 2026-12-06** by "Decision: keep listed" at the end: the queue is no longer trimmed to current capacity, and reversal no longer reallocates other pending rows.

Cancelling or voiding a follow-up returns its still-owed quantity to Delivery Remainders. The database caps the restored queue at the smaller of the line's recorded remaining quantity and ordered minus delivered. Open loads can be reduced or cancelled, so their quantities do not reduce this cap. Reversed rows get first claim, followed by pending rows on those lines. Within each group, the oldest row gets first claim, with row ID breaking timestamp ties. A void absorbs the pending remainder it created during partial completion and preserves an already-scheduled successor's link for later reversal.

The existing cancel, void and follow-up RPCs own these writes. Their role checks, receipt keys and callers stay in use. A follow-up derives the schedulable quantity from the locked order and line. Figures below 0.01 count as zero. Missing or changed product lines count as zero. Multiple pending rows can contribute to one load item without claiming the same capacity twice. On a successful schedule, obsolete rows are cancelled. A row temporarily covered by another open load stays pending, since that load may be cancelled or reduced. If every candidate is unavailable, the existing error rolls the transaction back. The F05 database guard still rejects over-scheduling on the same line.

The reversal and remainder update run in one transaction. The order lock serializes follow-ups and reversals for that order. The order-line locks serialize the calculation with other schedulers. A second request for a scheduled remainder fails, and a retry with the original key returns the existing receipt. The migration makes no bulk repair to historical rows. The scheduler checks pre-existing pending rows at use time.

The isolated Docker prover uses the real schema and authenticated RPC calls. It covers the old partial-completion and successor failures, same-key cancel and void retries, zero owed, a newer reversal beside an older stale row, oldest-first allocation, multiple rows on a line, and the minimum quantity. It checks that reversing a follow-up while an ordinary load covers a sibling remainder leaves both rows pending, and that cancelling the ordinary load leaves the full amount owed in the queue. It also checks refusal when all rows are unavailable, an order line is locked by another session, or a load would exceed the amount ordered. The rollback re-emits the three prior definitions and drops the private helper. Already recorded delivery and remainder changes stay recorded.

Resolved 2026-12-06 by the newest-first decision below: voiding a delivery with a live follow-up is refused, so its link is never deleted.

Follow-up issue. When all rows are stale, scheduling raises `NO_PENDING_REMAINDERS` and the attempted cleanup rolls back, leaving the rows pending. Map this error to a clear message or return a successful “nothing to schedule” result that commits the cleanup. PR #2537 owns `src/lib/errorSanitizer.ts`.

## Amendment 2026-12-06: Codex risks (rebuilt onto staging as 20270419200200)

Facts read on `origin/staging` 3300bfafa. The three re-emitted bodies were last defined in 20270126110000 (cancel), 20261107120000 (void) and 20261204100000 (follow-up); no later migration re-creates them, and the preflight pins their exact bodies, owner, settings and grants.

- **Soft-deleted deliveries (fixed).** No app path sets `deliveries.deleted_at`, every reader hides such rows, and an existing trigger refuses soft-deleting a completed delivery (`DELIVERY_COMPLETED_SOURCE_IMMUTABLE`), which is the only kind void and follow-up scheduling read. Cancel, void and follow-up scheduling now also treat a soft-deleted delivery as not found, so nothing is reversed or rescheduled from it. A soft-deleted *sibling* still counts as live in the quick-delivery check, which only stops the order from being auto-cancelled: the conservative outcome, unchanged.
- **Order-level invoices (refuted, plus a lock).** Auto-cancelling this delivery's own or a whole-order DRAFT/unposted invoice is the settled U2 rule and is unchanged. A draft never reaches the customer; once it is cancelled, `delivery_billing_remainders` (20270409120000) counts only active invoices, so any sibling load's delivered units show again under Bill the rest. Posted invoices are only flagged for review. New: cancel locks each invoice row before deciding, so a post that commits first is seen as posted and flagged, never cancelled from a stale read.
- **Stock restore row count (fixed).** Completion always takes stock from the `Main Warehouse` row (creating it if missing), so that is the right row. Cancel and void now refuse with `INVENTORY_ROW_MISSING` if the row has gone, rolling back the whole reversal instead of writing a ledger entry with no stock change. Cancel's receipt now counts the lines whose reservation it restored (`prebooked_reincremented`), which was always zero.

Proof case added: "When a scheduled follow-up is soft-deleted, cancel refuses and changes nothing, and a completed delivery cannot be soft-deleted at all; when the Main Warehouse row is gone, void refuses and leaves the delivery completed, the order owed nothing, no ledger row and no queue row" (prover `codexGuards`).

## Decision: newest first (Mason, 2026-11-22; reconfirmed 2026-12-06)

Cancel and void refuse with `FOLLOWUP_STILL_OPEN`, naming the newer trip, while any later delivery in this one's follow-up chain (walked through every level of `delivery_remainders` links) is still live: not cancelled, voided or soft-deleted. Staff undo the newest trip first, and each undo then returns its owed quantity to the queue. The check runs after the order lock, which every follow-up scheduler and reversal on that order also takes, so a new follow-up cannot appear between the check and the reversal. This also closes the earlier follow-up issue where voiding an ordinary delivery deleted the link to a live follow-up: that void is now refused.

Proof cases: "When the original trip is voided while its follow-up is scheduled, then the void is refused and nothing changes"; "When a follow-up with a scheduled successor is voided, then it is refused; once the successor is cancelled, the void succeeds and the queue holds exactly what is owed" (prover `codexGuards`, `completedVoid` scheduled-successor).

## Luna round 1 (2026-12-06, head 9d9e5cf21)

- HIGH fixed: when another open load covers part of a queue row, scheduling now keeps that covered part as its own pending row (same source delivery, age and reminder stamps), capped at what the line still owes. If the covering load is cancelled, the queue still holds the owed units. Prover `differentLine` (covered 3 and 4) cancels the covering load and schedules exactly the leftover.
- LOW deferred: the all-stale `NO_PENDING_REMAINDERS` message, logged in `docs/manual/known-issues.d/2026-12-06-followup-all-stale-remainders-message.md`.
- Luna round 2 (head 0fe961fab): MED fixed, cancel now checks the caller's active admin/sales-rep role before replaying a saved receipt (also Codex risk 64). LOW repeat of the all-stale message, deferred as above.

## Decision: keep listed (Mason, 2026-12-06, after Sol round 1)

Sol round 1 (head f4bfeac9f) found 3 HIGH, all from trimming or cancelling queue rows down to what was owed at that moment: a later cancel or void then made the goods owed again with no row left. Codex risks 58/59 and Luna round 1 had flagged the same mechanism, so the stop rule sent the trade-off to Mason. His answer: when the app is not sure a short item is still owed, keep it listed; it may show more than is really owed, but scheduling still re-checks and never sends more than was ordered.

Settled behavior:
- **Reversal** (cancel or void of a follow-up) touches only the rows that follow-up carried. Each gets its own quantity back; the oldest row on a line also gets any amount Edit Delivery added to the load, so the whole planned amount returns. Other pending rows are never shrunk or cancelled. A row is cancelled (link kept) only when it is certainly dead: the order is cancelled, voided or deleted, or the line's product changed. A void of a follow-up moves all its own pending rows to the trip before it, never deleting them (Mason option A below).
- **Scheduling** sends, per row, only what fits the line now (owed minus other open loads). The part that does not fit stays listed as its own pending row with the same source, age and reminder stamps. Rows that do not fit at all stay pending. Only a certainly dead row (product changed) is cancelled; a row under 0.01 stays pending and is skipped.
- **Accepted cost:** a row can stay listed while its line owes nothing (for example after Cancel Remaining and a void); scheduling skips it. Logged in `docs/manual/known-issues.d/2026-12-06-followup-all-stale-remainders-message.md`.

Proof cases (prover): reversal leaves other rows alone (`oldestPendingFirst`, `staleEarlierRemainder`); a voided follow-up raised by Edit Delivery returns 7, not 2 (`editedFollowupVoid`); Cancel Remaining then void keeps 6 listed and schedules only the 4 owed (`cancelRemainingThenVoid`); a covered row's leftover survives the covering load's cancellation (`differentLine`, `temporarilyCoveredRemainder`).

Sol round 1 MED/LOW: preflight now locks `deliveries` before `delivery_remainders` (an in-flight old cancel or void finishes before the link check) and recognises a follow-up only by a note naming another delivery of the same order or by its creation entry (a free-text "Follow-up for the north field" no longer counts); the decision-log wording now says built, not live. Deferred with records: the all-stale `NO_PENDING_REMAINDERS` message; Fix Delivery's preview not yet showing the newest-first refusal; the service-role maintenance restore of a cancelled follow-up leaving it unlinked.

## Sol round 2 (head d8a50034c)

- HIGH 1 fixed: a line Edit Delivery added to a follow-up has no linked row, so cancel and void now also list that line's planned amount under the same source delivery (unless the order is closed or the product changed). Prover `addedLineVoid`: B's 5 is listed after the void, not lost.
- HIGH 2 (a sales rep can schedule a follow-up from another rep's delivery) is the existing authority model, not new: the staging scheduler already lets any active admin or sales rep schedule any queue row, `cancel_delivery` lets any of them cancel any delivery, and the table policy `del_rem_update` (20260511060000) lets any sales rep edit any queue row directly. Reps work with any customer (decision 2026-10-13). Changing it is a business call for Mason.
- MED fixed: rows and leftovers under 0.01 now stay listed (only a changed product cancels a row); the newest-first walk stays within the order; follow-ups are recognised only by the scheduler's creation entry (a dispatch note naming another trip no longer counts); `SET LOCAL lock_timeout = '5s'`; the rollback script merges pending rows of the same source and line so the restored scheduler can take them.
- MED deferred with records: Fix Delivery preview; service-role maintenance restore (`known-issues.d/2026-12-06-followup-all-stale-remainders-message.md`). LOW deferred: all-stale message (same record).

## Decision: keep and warn on void (Mason, 2026-12-06, option A)

Sol rounds 2, 3 and 4 each found a new HIGH in one mechanism: a void deleting a trip's Delivery Remainders rows (round 4: a raised line on a cancelled newer trip listed 6 of 7 owed; a product added only on a cancelled later trip vanished when the first trip was voided). The stop rule sent the trade-off to Mason. His answer, "Job 10: A":
- Voiding a follow-up never deletes its pending rows; they all move to the trip before it. The list may show more than is owed; scheduling re-checks the order line and never sends more than was ordered. Rows of a closed (cancelled, voided or deleted) order are dead and are still deleted.
- Voiding a first trip keeps the legacy deletion (the whole trip is undone and the order itself shows what is owed), and the void's activity entry now says "N item(s) left Delivery Remainders; the order still owes them, schedule from the order."

Proof: `newerTripAddedLineVoid`, `firstTripVoidWarns`, plus the updated expectations in `editedFollowupVoid`, `addedLineVoid` and the completed-void cases.

## Change: count a voided trip's own shortfall once (Mason, 2026-12-07, Sol round 6 finding 3)

Moving every pending row listed a partial follow-up's shortfall twice: the void puts back the trip's whole planned amount, which already holds what it left undelivered, and the shortfall row moved as well (a 2-unit trip that delivered 1 listed 3). Mason: "change that decision and fix the 3rd new issue". Now, per order line, the void drops as much of the trip's own pending rows (oldest first) as the trip left undelivered (planned minus delivered); only the rest, which a cancelled newer trip added, moves to the trip before it. Proof: the partial completed-void cases list exactly the 4 owed and the replacement takes 4 with nothing left over; `editedFollowupVoid` lists 7, `addedLineVoid` 7, `newerTripAddedLineVoid` 7.
