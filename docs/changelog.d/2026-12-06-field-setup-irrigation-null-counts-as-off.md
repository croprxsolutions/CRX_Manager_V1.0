## 2026-12-06 - Field Setup: checking then unchecking Irrigation no longer undoes another user's change

- Closes #3095.

### What changed
- Field Setup treats a field with no stored irrigation value the same as "not irrigated" when it works out which details the user changed. Checking then unchecking Irrigation before saving is no longer sent as a change, so it can't turn off irrigation another user turned on meanwhile.

### Proof
- New test in `src/pages/FieldSetup.saveNavigation.test.tsx` (#3095): checks then unchecks Irrigation on a field with no stored value, edits the notes and saves; the save names only `notes` as changed. It fails on the old code (irrigation was listed too).
- All 70 Field Setup tests pass; type check and lint are clean.

### Not verified
- Not run against a database or in the browser.
