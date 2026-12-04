## 2026-12-04 — Accepted limits when an EPA change clears label values

**Severity:** LOW. **Area:** Product label data. **Status:** ACCEPTED. **Owner:** Mason Wells. **Tracked:** #2952.

- The previews do not list the label values the save will clear.
- Staff must re-enter values from the correct label. The database cannot verify their source.
- Coverage counts any non-null maximum label rate, even if its unit is missing.
- The Chemical Application Report, printed field sheet, WPS notice and customer spray proof use the sprayed label when matching history is available. The WPS notice and customer proof also take the signal word from that history. Explicit job-line REI and PHI take precedence on the report, field sheet and customer proof. The WPS notice takes both intervals from the label.
- Products corrected before this migration have no history for those corrections. A reprint falls back to the current product label when it has no matching first correction after the job kept its EPA. For older jobs marked “Not recorded,” a reprint can display blank or replacement-label intervals after a catalog correction.
- A concurrent EPA correction can write its history row before the job records its kept EPA. The job’s `FOR KEY SHARE` lock permits non-key EPA updates. In that overlap, the lookup can miss the correction and fall back to the current product label.
- Crew job cards in Field View show live product REI and PHI for in-progress work. The Field Application Invoice PHI warning also reads current product PHI. The optional Applicator Safety Sheet uses its approved current-label source.
- Products corrected before this change keep their existing values. The review list for those products is a follow-up.
- Browser tabs already open during cutover can still show the old EPA number and label values until refreshed.

- A Label Review draft whose EPA text differs from the product’s after normalizing whitespace and case must be rejected and recreated. OCR punctuation, an “EPA Reg. No.” prefix, or different dashes can cause a mismatch. The December 4, 2026 production snapshot had 295 decided drafts, zero pending drafts, and zero mismatches.
- Setting an EPA number for the first time counts as a change. An EPA-only Label Review draft can set that first number and clears the prior label values. Save the new EPA first before reviewing a draft with label values.
- A product without an EPA number, such as a fertilizer, cannot accept or edit a Label Review draft that also has no EPA number. The December 4, 2026 production snapshot had no drafts in this situation.
- Product Detail keeps REI, PHI, their not-applicable flags, and signal word when their saved values change in the same update as the EPA number. The maximum rate and unit are kept together if either changes. Unchanged values clear.
- If one admin looks up EPA A and another admin changes the product to EPA B before the first admin creates the draft, draft creation can snapshot EPA B while the draft holds values from EPA A.
- After an EPA correction clears the maximum label rate, the over-rate block cannot run until the label maximum is re-entered. The job line shows “No label max on file”.
- The disposable report proof mirrors the browser’s history lookup in SQL. It exercises the customer-proof RPC directly. The browser’s actual API filters and WPS notice rendering need separate end-to-end verification.
