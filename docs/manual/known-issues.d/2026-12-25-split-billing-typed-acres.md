## 2026-12-25 — Follow-ups around Split Billing and the spray record

**Severity:** MED. **Area:** Field billing, Split Billing, Jobs. **Status:** OPEN.
**Owner:** unassigned; item 2 waits for Mason. **Tracked:** #3269.

1. **The database does not compare the acres and product amounts on a split with the spray record.** The page shows the recorded ones and
   warns when they differ (Mason, 2026-12-25: "Warn them"). By his decision a different number is still saved, so nothing more is planned.
2. **A field with no planned acres, beside fields that have them, is recorded at 0 acres when the phone card lists no fields.** Split
   Billing and Transfer to Invoice then both leave it off. It belongs with the phone form question already waiting for Mason (item 3 of
   `2026-12-25-spray-notice-and-completion-followups.md`).
3. **The acres on a finished job's record cannot be corrected in the app.** Undo filing is for blend tickets, and corrections are for
   field-work jobs.
4. **Saving a split again does not compare versions on the server.** On the screens a saved split opens read-only, so only the page that
   first saved it can save it again, and `20270502120000` refuses a save on a closed split. A version sent with the save would cover it
   should a saved draft ever become editable.
5. **A split can be saved without a source job.** It is then not compared with any job.
6. **Split Billing does not check whether the source job was deleted.** Transfer to Invoice does (`JOB_DELETED`).
