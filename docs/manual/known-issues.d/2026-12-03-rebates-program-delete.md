## 2026-12-03 — Make rebate program deletion atomic

**Severity:** MED. **Area:** Rebates. **Status:** OPEN. **Owner:** unassigned.

Delete a rebate program and its claims in one database transaction so a failed program deletion preserves claim history. The access screen PR refreshes both lists after a delete attempt. The transaction belongs in a separate database change.
