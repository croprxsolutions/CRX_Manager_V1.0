## 2026-12-06 — Field marker retention proof skips the "former assignee still sees the field" case

**Severity:** LOW. **Area:** field markers, test coverage. **Status:** OPEN.
**Owner:** unassigned. **Tracked:** #2541 (PR #3175).

The disposable-database proof for marker retention unlinks the applicator from the job and deletes the field in one step. It does not cover a field that still exists where a former assignee can still see it through a spray record, so it never checks that person's view of an old save result. The migration only narrows what a reader can see, so this is a missing test, not a known wrong result. Add the case to `scripts/smoke/prove-field-marker-retention-real-schema.mjs` when that script is next touched.

Second gap (Sol, round 2): every marker save in that proof happens before the upgrade, so it never checks that a marker saved after the upgrade still gets a receipt. The migration does not touch the receipt-creating trigger, so this is also a missing test. Add that case in the same change.
