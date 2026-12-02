## 2026-11-25 — Field Setup (#2558): deferred follow-ups

**Severity:** LOW. **Area:** Field Setup (who-pays split, payer notes). **Status:** OPEN (two items left; the rest fixed 2026-12-01).
**Owner:** unassigned. **Tracked:** #2558 (merged into staging), "Follow-ups" section.

- **Still open from #2498:** one call for `save_field` and `set_field_billing_split` together. Not small: it changes `save_field`'s signature and replay rules (Sol list) and needs both writers behind one retry key; today a refused or failed split save leaves the field details saved, and the screen says so and retries only the split. Do it with the FP-3/FP-4 writer work.
- **Still open from #2498:** check the applicator-directions link in the printed PDF. Needs a real printed job PDF rendered and read by eye; not a code change until the check finds something.
