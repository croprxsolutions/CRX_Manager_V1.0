## 2026-12-04 — Accepted limits when an EPA change clears label values

**Severity:** LOW. **Area:** Product label data. **Status:** ACCEPTED. **Owner:** Mason Wells. **Tracked:** #2952.

- The previews do not list the label values the save will clear.
- Staff must re-enter values from the correct label. The database cannot verify their source.
- Coverage counts any non-null maximum label rate, even if its unit is missing.
- Reprinted chemical reports fall back to the product’s current REI and PHI, which may be blank after a correction.
- Products corrected before this change keep their existing values. The review list for those products is a follow-up.
- Browser tabs already open during cutover can still show the old EPA number and label values until refreshed.
