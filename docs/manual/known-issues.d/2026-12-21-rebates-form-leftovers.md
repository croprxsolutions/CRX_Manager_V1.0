## 2026-12-21 — Rebates forms: edits during a save, stale program overwrite, empty-amount typing

**Severity:** MED. **Area:** Rebates. **Status:** OPEN. **Owner:** unassigned.

Found by the Luna and Sol reviews of the rebate program form fix. None was caused by that fix.

- Program and claim fields stay editable while a save is running. A change typed after pressing save can be lost when the save succeeds and the form closes.
- Two admins editing the same program: the second save sends every field, so values the second admin never touched overwrite the first admin's change.
- A half-typed amount such as `1e` reaches the program save as an empty number input and is saved as $0.00 (a blank amount is accepted on purpose; the form cannot tell the two apart).
- A claim-create reply that is non-empty but has no claim number closes the form and reports "created" without confirming which claim was saved.
- Closing the Add Program form and opening a new one after a lost reply starts a fresh id, so an admin who re-enters the same program can still create a copy (the stable id only protects retries inside one form).
- The claim-create service accepts a quantity under 0.005 (stored as zero) and a claim for a closed program; only the screen's picker filters those.
- Sub-cent per-unit rebates cannot be stored: the column holds whole cents (`numeric(10,2)`). Decided (Mason's decision, relayed by the overnight coordinating session, 2026-12-22): keep refusing amounts such as $0.015 on the screen; no database change. A direct database write with a fraction of a cent is still rounded by the column.

Related and still parked: `2026-12-03-rebates-claim-retry.md` (claim-save lost-reply redesign).
