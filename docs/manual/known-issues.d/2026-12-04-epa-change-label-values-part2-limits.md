## 2026-12-04 — Accepted limits when an EPA change clears label values

**Severity:** LOW. **Area:** Product label data. **Status:** ACCEPTED. **Owner:** Mason Wells. **Tracked:** #2952.

- The previews do not list the label values the save will clear.
- Staff must re-enter values from the correct label. The database cannot verify their source.
- Coverage counts any non-null maximum label rate, even if its unit is missing.
- Reprinted chemical reports fall back to the product’s current REI and PHI, which may be blank after a correction.
- Products corrected before this change keep their existing values. The review list for those products is a follow-up.
- Browser tabs already open during cutover can still show the old EPA number and label values until refreshed.

- A Label Review draft whose EPA text differs from the product’s after normalizing whitespace and case must be rejected and recreated. OCR punctuation, an “EPA Reg. No.” prefix, or different dashes can cause a mismatch. The December 4, 2026 production snapshot had 295 decided drafts, zero pending drafts, and zero mismatches.
- Setting an EPA number for the first time counts as a change. An EPA-only Label Review draft can set that first number and clears the prior label values. Save the new EPA first before reviewing a draft with label values.
- A product without an EPA number, such as a fertilizer, cannot accept or edit a Label Review draft that also has no EPA number. The December 4, 2026 production snapshot had no drafts in this situation.
- Fixed in this candidate. Product Detail keeps REI, PHI, their not-applicable flags, maximum rate and unit, and signal word when their saved values change in the same update as the EPA number. Values carried over from the previous label clear.
- If one admin looks up EPA A and another admin changes the product to EPA B before the first admin creates the draft, draft creation can snapshot EPA B while the draft holds values from EPA A.
- After an EPA correction clears the maximum label rate, the over-rate block cannot run until the label maximum is re-entered. The job line shows “No label max on file”.
