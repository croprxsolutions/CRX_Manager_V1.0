## 2026-12-06 - Field Setup: recheck the duplicate-name warning when a save picks up a new owner

Closes #3096.

What changed: after a save, Field Setup re-reads the field. If that re-read returns a different owner (or name) because another user changed it, the duplicate-field-name warning is now checked again against the owner the re-read returned. Before, it stayed checked against the previous owner's fields.

Proof: a new test in `src/pages/FieldSetup.saveNavigation.test.tsx` saves a field whose re-read returns a new owner that already has a field with the same name; the warning now shows. The test fails on the old code. All 69 Field Setup tests pass; type check and lint are clean.

Not verified: not tried on staging in a browser.
