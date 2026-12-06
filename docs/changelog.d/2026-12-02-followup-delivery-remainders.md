## 2026-12-02 - Restore still-owed follow-up delivery quantities

- Cancelling or voiding a follow-up restores queue rows up to what the order line still owes. Open loads can change, so temporarily covered quantities stay in the queue. Reversed rows get first claim, and the oldest rows take priority within each group. A partial follow-up's undelivered quantity is counted once. (#2179)
- Scheduling a follow-up recalculates capacity for each order line. Stale rows do not block other lines, and quantities under 0.01 produce no load item. (#2273)
- Follow-up trips are undone newest first: cancel and void refuse (`FOLLOWUP_STILL_OPEN`) while a newer trip in the chain is still live, naming the trip to undo first (Mason, 2026-11-22).
- Follow-up issue. When all rows are stale, `NO_PENDING_REMAINDERS` leaves them pending. Map the error to a clear message or return “nothing to schedule” and save the cleanup. PR #2537 owns the error message file.
- Cancel, void and follow-up scheduling ignore a soft-deleted delivery. Cancel and void refuse instead of recording a stock restore when the Main Warehouse stock row is missing, and cancel locks each invoice before auto-cancelling it so a just-posted invoice is flagged, not cancelled.
