## 2026-12-06 — Field 2.2: crews see restricted-use questions before the first pass

- The crew's job work screen data and the extra-field picker now list each field's restricted-use questions for its state, so the first pass on a field (an extra one included) can answer them.
- Migration `20270418030000_field_crew_rup_prompts.sql` (local candidate, not applied). The batch switch stays off.
- The tank check is not changed here: Mason decided crews must not be refused for tank numbers, and that check is being redesigned in its own change.
- Proof: `node scripts/smoke/prove-field-work-entries-real-schema.mjs` (case 22t fails on staging before the migration and passes after).
- Not verified: the live database (nothing applied); the phone screen does not show the questions yet.
