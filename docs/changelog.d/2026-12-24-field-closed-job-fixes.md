## 2026-12-24 - Fix a tank or a pass on a closed or invoiced field job

New migration `20270503070000_admin_reads_invoiced_tank.sql` (not applied anywhere live): an admin can open a tank on an
invoiced field job, so it can be corrected on the tablet like a tank on a closed job. Everyone else is refused as before.

Job page, while a correction is open:

- **Correct this tank** now also shows to an admin on an invoiced job.
- **Edit pass** changes a pass's acres per tank, gallons per acre, start, finish and start weather. Everything else on the
  pass stays exactly as saved. Shown to the people who may already remove that pass.
- **Add a missed pass** adds a pass the crew never logged, on a field and tank of the job.
- The tank mismatch list is read again after a pass is saved.

Finish files the changed spray records again. No invoice changes, and a pass moves no stock. A pass sent twice, or sent again
after a lost reply, is saved once. Contract: `docs/plans/2026-12-24-field-closed-job-fixes-CONTRACT.md` (#3941).
