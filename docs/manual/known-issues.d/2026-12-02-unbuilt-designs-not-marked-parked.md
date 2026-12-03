## 2026-12-02 — Five unbuilt design docs do not say whether they are parked

**Severity:** LOW. **Area:** Docs. **Status:** OPEN (waiting on a Mason decision).
**Owner:** Mason (decision). **Tracked:** #3000 (docs second pass).

These design docs describe work that has not been built, but none of them says whether it is planned, parked or dropped, so a reader can mistake them for current plans:

- `docs/plans/2026-06-14-spray-compliance-data-model.md`
- `docs/plans/2026-06-10-grower-portal-brainstorm.md`
- `docs/plans/2026-10-21-goal7-quickbooks-stripe-groundwork.md`
- `docs/plans/2026-10-26-quoting-flexibility-improvements-BRAINSTORM.md`
- `docs/plans/2026-11-08-foundation-roadmap.md`

Fix: Mason says, for each, "parked", "planned" or "dropped"; add a one-line status under each title and delete this file in that PR.
