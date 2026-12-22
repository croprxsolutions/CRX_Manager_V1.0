## 2026-12-21 — Every delivery edit needs the Deliveries page

**Decision (Mason, in session, 2026-12-21: "Yes, refuse"):** the database refuses any delivery edit from a sales rep whose Deliveries page is turned off. Admins are never limited by it.
**Why:** it matches the rule for unassigning a driver and the 2026-12-12 rule for scheduling follow-up deliveries (`2026-12-12-pr3557-followup-view-scope.md`).
**What this forbids/implies:** `edit_delivery` checks the page on every call, before it looks up an earlier save, and answers `PAGE_ACCESS_DENIED: deliveries`. Reps with the page on, and admins, notice nothing. `batch_reschedule_deliveries` and `reassign_delivery` (office callers) follow the same rule, and signed-in users can no longer update a delivery row directly. Creating, cancelling, voiding and completing a delivery are separate questions (#3637, #3652).
