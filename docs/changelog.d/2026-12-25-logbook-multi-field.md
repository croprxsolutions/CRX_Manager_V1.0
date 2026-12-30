## 2026-12-25 - A job on several fields shows on every field, with that field's own acres (#3807)

When one job or blend ticket covered several fields, the By Field logbook and the Field Dashboard showed it only on the first field, with the whole job's acres, and showed nothing on the others.

- **By Field logbook and Field Dashboard:** the job shows once on each of its fields, with that field's own acres. The dashboard's season applications, acres and products count the same records. On a record with several fields, one recorded with 0 acres (not sprayed, or left blank) shows 0 acres, never the whole job's. A blend ticket field nobody entered acres for shows blank acres, because the record holds that field's whole size instead.
- **By Customer, By Applicator and FAA logbooks:** still one line per record with its total acres, now naming every field. A field recorded with 0 acres reads "(0 acres)". When the fields are in different places, the FAA logbook lists each county with its own state.
- **By Field headings:** Volume and Products now read "(whole record)", on screen (Volume) and in the CSV and PDF, because those amounts are filed for the whole job and are not split by field.
- Records on one field, and older records with no field list, read exactly as before. Who may open each report is unchanged, and no stored record changes.

Migration `20270503140000_logbook_multi_field_records.sql` (local candidate, not applied).

Proof: `scripts/smoke/prove-logbook-multi-field-real-schema.mjs` on a throwaway database built from the production baseline and every earlier migration: the bug before, the fix after, one-field and older records identical, every role, and the undo. The heading is covered by `LogbookReport.test.tsx`. Not tried on staging or production.
