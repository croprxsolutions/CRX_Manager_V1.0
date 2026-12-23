## 2026-12-22 — No-cost items: minor notes from the second Sol review of PR #4341

**Severity:** MED. **Area:** Products (no-cost items). **Status:** OPEN (same follow-up as blend tickets and Split Billing).
**Owner:** unassigned.

Sol passed the change and listed these. Reported from the code, not reproduced:

- **Cost Basis section (MED):** on a marked product the page still lets an admin preview and approve a real cost before the
  database refuses it. Lock the section.
- **Lost reply, new reason (MED):** if the first mark saved but its reply was lost, a retry with a different reason reports
  success while the first reason stays. Show the saved reason.
- **Stalled request (MED):** the confirm box cannot be closed while a mark request hangs. Add a time limit.
- **Renamed while confirming (MED):** the mark does not check that the product still has the name and size shown. Send them along.
- **Retry after losing admin (MED):** an admin demoted while a retry waits can still get the first mark's saved reply. Nothing new is written.
- **LOW:** the rollback proof does not check that `no_cost_eligible` is gone.
