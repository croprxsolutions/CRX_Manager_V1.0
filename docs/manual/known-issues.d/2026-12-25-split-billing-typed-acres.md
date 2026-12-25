## 2026-12-25 — Split Billing does not compare the acres typed with the acres filed

**Severity:** MED. **Area:** Field billing, Split Billing. **Status:** OPEN.
**Owner:** unassigned. **Tracked:** #3269.

A split invoice for a job uses the acres typed on the page. For a field the spray record has at 0 acres the database now refuses it (`20270503150000`), but for a field above 0 a different number is accepted without a note: 40 typed for a field filed at 30 changes how the bill is divided between the growers. Transfer to Invoice uses the filed acres. A note on the page showing the filed acres would be the light fix.
