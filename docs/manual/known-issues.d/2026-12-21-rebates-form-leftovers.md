## 2026-12-21 — Rebates forms: edits during a save, stale program overwrite, empty-amount typing

**Severity:** MED. **Area:** Rebates. **Status:** OPEN. **Owner:** unassigned.

Found by the Luna and Sol reviews of the rebate program form fix. None was caused by that fix.

- Program and claim fields stay editable while a save is running. A change typed after pressing save can be lost when the save succeeds and the form closes.
- Two admins editing the same program: the second save sends every field, so values the second admin never touched overwrite the first admin's change.
- A half-typed amount such as `1e` reaches the program save as an empty number input and is saved as $0.00 (a blank amount is accepted on purpose; the form cannot tell the two apart).
- A claim-create reply that is non-empty but has no claim number closes the form and reports "created" without confirming which claim was saved.
- Sub-cent per-unit rebates cannot be stored: the column holds whole cents (`numeric(10,2)`). The screen now refuses them; whether the business ever needs fractions of a cent is Mason's call.

Related and still parked: `2026-12-03-rebates-claim-retry.md` (claim-save lost-reply redesign).
