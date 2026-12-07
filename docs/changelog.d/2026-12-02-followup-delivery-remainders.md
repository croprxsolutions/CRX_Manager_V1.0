## 2026-12-02 - Restore still-owed follow-up delivery quantities

- Cancelling or voiding a follow-up puts what it carried back on the Delivery Remainders queue, including any amount Edit Delivery added, and never shrinks other queue rows. A partial follow-up's undelivered quantity is counted once. Unsure short items stay listed (Mason, 2026-12-06). (#2179)
- Scheduling a follow-up sends only what fits each order line now and keeps the rest listed. Stale rows do not block other lines, and quantities under 0.01 produce no load item. (#2273)
- Follow-up trips are undone newest first: cancel and void refuse (`FOLLOWUP_STILL_OPEN`) while a newer trip in the chain is still live, naming the trip to undo first (Mason, 2026-11-22).
- Follow-up issue. When all rows are stale, `NO_PENDING_REMAINDERS` leaves them pending. Map the error to a clear message or return “nothing to schedule” and save the cleanup. PR #2537 owns the error message file.
- Cancel, void and follow-up scheduling ignore a soft-deleted delivery. Cancel and void refuse instead of recording a stock restore when the Main Warehouse stock row is missing, and cancel locks each invoice before auto-cancelling it so a just-posted invoice is flagged, not cancelled.
