## 2026-12-06 — Field 2.2: a crew pass save that overlaps an office acre closure retries

If the office closed a field's remaining acres while a crew's pass save on that field was waiting, the crew's new "acres left" report could be treated as already settled, so the job could close without the office seeing it. The crew's save now gets "The office just closed acres on this field. Refresh and save again." once, and the retry is ordered after the closure. The same holds for an office restore, keep or clear of a pass and an office note link on that field. The batch switch is still off in production.

- Migration `20270417150000_field_pass_closure_race.sql` (local candidate, not applied): re-emits `save_field_work_pass`, `review_field_work_pass` and `link_field_work_pass_field` with that one check added.
- Proof: `node scripts/smoke/prove-field-work-entries-real-schema.mjs` (cases 22s and 18r; 22s fails on staging before the migration and passes after).
- Not verified: the live database (nothing applied).
