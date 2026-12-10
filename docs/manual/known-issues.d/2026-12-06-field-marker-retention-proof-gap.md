## 2026-12-06 — Field marker retention proof skips the "former assignee still sees the field" case

**Severity:** LOW. **Area:** field markers, test coverage. **Status:** OPEN.
**Owner:** field-app screens lane. **Tracked:** #3225; original work: #2541 (PR #3175).

The disposable-database proof for marker retention unlinks the applicator from the job and deletes the field in one step. It does not cover a field that still exists where a former assignee can still see it through a spray record, so it never checks that person's view of an old save result. The case remains deferred until the visibility behavior and any needed database change are verified; no live behavior has been confirmed.

The proof also checks a marker saved after the upgrade: it gets a receipt that remains after the marker is deleted, and its ID stays reserved. The former-assignee case above remains open under #3225.
