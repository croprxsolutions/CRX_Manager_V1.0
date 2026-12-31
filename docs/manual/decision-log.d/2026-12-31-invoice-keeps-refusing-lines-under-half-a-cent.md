## 2026-12-31 — The invoice keeps refusing a line that comes to under half a cent

**Decision (Mason, 2026-12-31):** "refuse". The question he answered: if so little is sprayed that a line comes to under half a cent, should the invoice keep refusing the whole job, or bill that line at $0.00?
**Why:** Mason gave no reason; keeping the refusal was the recommendation put to him, because a priced line at $0.00 would look like product given away. It only happens when almost nothing was sprayed, such as 0.032 of 33 acres at 1 fl oz per acre.
**What this forbids/implies:** the database rule (`JOB_LINE_ROUNDING`) stays as it is. The office corrects the line before invoicing. Details: `docs/manual/known-issues.d/2026-12-23-tiny-gallon-amounts.md`.
