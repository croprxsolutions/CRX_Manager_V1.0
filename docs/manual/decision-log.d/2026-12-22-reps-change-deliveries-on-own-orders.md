## 2026-12-22 — Sales reps change deliveries only on their own orders

**Decision (Mason, in session, 2026-12-22: "limit reps to their own orders"):** a sales rep edits a scheduled delivery, changes its driver or cancels it only when the order is theirs. When that rep is away, other reps may move the date and nothing else; an admin does the rest. An order with no rep named is open to any rep.
**Why:** the order's rep plans its deliveries, but a grower should not be stuck on a date when that rep is out.
**What this forbids/implies:** the database refuses it (`DELIVERY_OTHER_REP`), not only the screen. It narrows "Sales reps work with ANY customer" (2026-10-13) for changing a scheduled delivery only; customers, quotes, bookings and invoices keep that rule. Any rep can still schedule a follow-up (`2026-12-22-any-rep-schedules-follow-up-deliveries.md`), start and complete a delivery. Do not widen or narrow this without a new decision.
