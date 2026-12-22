## 2026-12-22 — Return unit-spelling fix goes ahead; the old-credit units gap is logged separately

**Decision (Mason, relayed by the overnight coordinating session, 2026-12-22):** "go ahead with the unit fix, log the gap separately". The unit-spelling fix (`20270429230200_return_unit_case.sql`) is not held for one finding: when a stored return is re-checked, older credits that name no invoice line are compared by cents but not by units. That logic is unchanged by the fix, and production holds no invoice lines.
**Why:** The gap predates the fix, no live row can reach it, and fixing it needs its own proof case (an old credit plus a stored allocation).
**What this forbids/implies:** The ruling covers that one finding only. It waives no review, proof or gate; the migration still needs its reviews on its final head. The gap's home is `docs/manual/known-issues.d/2026-12-22-return-legacy-credit-units.md` and issue #4352.
