## 2026-12-01 — Field Setup shows merged part acres right after a boundary save

When drawn parts overlap, `set_field_boundary` merges them on save, but Field Setup kept showing the pre-merge part acres and the "This field bills N ac" total until reload. After a successful boundary save, Field Setup now re-reads the parts with `get_field_polygons` (new helper `savedPartsToDrawn`, shared with the page load). The re-read is skipped if the user edited a part while the save was in flight, and a failed read logs to Sentry and warns the user that part acres may be out of date until reload (the saved acres are right). A part edited mid-save now stays marked unsaved. No database, billing or saved-acres change.

Proof: new test in `FieldSetup.saveNavigation.test.tsx` (server returns merged 30/35 ac parts after save; screen shows them) fails without the fix and passes with it; all 55 FieldSetup tests, `tsc --noEmit` and eslint pass. Not run: a live browser walkthrough.

The known-issues file `2026-11-29-field-setup-part-acres-stale-after-overlap-save.md` is deleted: its only item is fixed.
