## 2026-12-25 — Two small gaps around the date a job was sprayed

**Severity:** LOW. **Area:** Jobs, Complete Job, harvest warning. **Status:** ACCEPTED.
**Owner:** unassigned. **Tracked:** #4681 (item 10 is the first gap).

1. **A logged pass whose date is edited in the instant before filing is not noticed.** The form reads the job again after the
   confirm box, and that read compares the pass dates. An edit after it is missed, because saving a pass's date does not move the
   job's version. Nothing wrong is filed: the record gets the day the person confirmed. A pass date only sets the suggested day and
   a note on the form.
2. **The harvest warning on an older job can count from another day than its spray record.** The job page counts from the later
   of the planned day and the day the job was started, so the warning can last longer than needed,
   and never ends too soon. A job completed before migration
   `20260707050000` has its record under the planned day. The grower's notice reads the record's own day.
