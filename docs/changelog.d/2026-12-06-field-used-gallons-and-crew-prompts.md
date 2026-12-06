## 2026-12-06 — Field 2.2: tank check uses gallons used; crews see restricted-use questions before the first pass

- The tank check (run on pass save, office restore, close and the work reader) allowed spray records up to 5% over the full tank, so with a big leftover the legal spray record could claim far more chemical than left the tank. The 5% (Mason's calibration allowance) now applies to the gallons actually used: a 300-gallon tank with 200 left allows records up to 105 gallons, not 115. New: a leftover bigger than the tank is refused (before, a leftover up to 5% over the tank passed).
- The crew's job work screen data and the extra-field picker now list each field's restricted-use questions for its state, so the first pass on a field (an extra one included) can answer them.
- Migration `20270417160000_field_used_gallons_and_crew_prompts.sql` (local candidate, not applied). The batch switch stays off.
- Proof: `node scripts/smoke/prove-field-work-entries-real-schema.mjs` (cases 9g and 22t fail on staging before the migration and pass after).
- Not verified: the live database (nothing applied); the phone screen does not show the questions yet.
