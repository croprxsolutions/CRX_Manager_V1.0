## 2026-12-06 — Delivery Remainders: scheduling when every row is stale shows a raw error

**Severity:** LOW. **Area:** deliveries. **Status:** OPEN.
**Owner:** unassigned. **Tracked:** #2179/#2273 follow-up (PR for `20270419120000_restore_followup_delivery_remainders.sql`).

When every pending remainder row on a delivery is stale (the order line no longer owes anything or the product changed), scheduling a follow-up refuses with `NO_PENDING_REMAINDERS`. The refusal rolls back the cleanup, so those rows stay pending and staff see the raw code. Fix: map the code to a clear message ("nothing left to schedule") or return a successful "nothing to schedule" result that commits the cleanup. The error-message file is also changed by PR #2537, so wait for it.
