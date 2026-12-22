## 2026-12-22 — Credits that name no invoice line do not use up units when a stored return is re-checked

**Severity:** LOW (no live rows). **Area:** Returns. **Status:** OPEN.
**Owner:** unassigned.

The stored-allocation re-check in `_return_check_parts_20270315` has a branch for older credits that name no invoice line (written before A2). That branch compares the cents they used with what is left, but not the units, and does not apply the allocator's oldest-line-first deduction to each stored line. Reviewers found that a stored return could then pass against a line whose units are already used while a later line still has room. The logic is unchanged by the unit-spelling fix (`2026-12-15-return-unit-case`), which only lets such a credit be counted when its unit is spelled differently. Production holds no invoice lines, so no such credit exists today. Decide whether to keep that old-credit branch at all or to make it per-line; a per-line check needs a proof case that builds an old credit plus a stored allocation.

Decision of 2026-12-22: `docs/manual/decision-log.d/2026-12-22-return-unit-case-old-credit-gap.md`. GitHub issue: #4352.
