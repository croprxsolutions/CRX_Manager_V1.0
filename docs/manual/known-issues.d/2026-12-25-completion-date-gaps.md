## 2026-12-25 — Two small gaps around the date a job was sprayed

**Severity:** LOW. **Area:** Jobs, Complete Job, post-notice, harvest warning. **Status:** ACCEPTED.
**Owner:** unassigned. **Tracked:** #4681 (item 10 is the second gap).

1. **A notice for an older job can state a different day than its spray record.** The job page takes the date in the grower's
   notice and the harvest warning from the job's start time (`sprayedDay` in `src/pages/JobDetail.tsx`). Since migration
   `20260707050000` a completion files its record under the Central day of that same start, so the two agree, and a
   finished job's start time can no longer be edited (`20270429140000`). A job completed before that first migration has its
   record under the planned day, and the page shows the start day. The start is the better answer for when it was sprayed,
   and the harvest warning counts from the later of the two days, so it is never too early. Reading the record's own date
   would add a read to every job page for jobs that are already old. No record, stock or bill is affected.
2. **A logged pass whose date is edited in the instant before filing is not noticed.** The form reads the job again after the
   confirm box, and that read compares the pass dates. An edit after it is missed, because saving a pass's date does not move the
   job's version. Nothing wrong is filed: the record gets the day the person confirmed. A pass date only sets the suggested day and
   a note on the form.
