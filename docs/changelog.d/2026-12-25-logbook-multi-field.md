## 2026-12-25 - A job on several fields shows on every field sprayed, with that field's own acres (#3807)

When one job or blend ticket covered several fields, the By Field logbook and the Field Dashboard showed it only on the first field, with the whole job's acres, and showed nothing on the others.

- **By Field logbook and Field Dashboard:** the job shows once on each field that was sprayed, with that field's own acres. The dashboard's season applications, acres and products count the same records. A field the job planned but that got 0 acres no longer shows it. A field whose acres were left blank still shows it, with 0 acres.
- **By Customer, By Applicator and FAA logbooks:** still one line per record with its total acres, now naming every field sprayed. When the fields are in two states, each county on the FAA logbook carries its state.
- **By Field headings:** Volume and Products now read "(whole record)", on screen (Volume) and in the CSV and PDF, because those amounts are filed for the whole job and are not split by field.
- Records on one field, and older records with no field list, read exactly as before. Who may open each report is unchanged, and no stored record changes.

Migration `20270503140000_logbook_multi_field_records.sql` (local candidate, not applied).

Proof: `scripts/smoke/prove-logbook-multi-field-real-schema.mjs` on a throwaway database built from the production baseline and every earlier migration: the bug before, the fix after, one-field and older records identical, every role, and the undo. The heading is covered by `LogbookReport.test.tsx`. Not tried on staging or production.
