## 2026-12-25 — Follow-ups around Split Billing and the spray record

**Severity:** MED. **Area:** Field billing, Split Billing, Jobs. **Status:** OPEN.
**Owner:** unassigned; item 2 waits for Mason. **Tracked:** #3269.

1. **The database does not compare the acres and product amounts on a split with the spray record.** The page shows the recorded ones and
   warns when they differ (Mason, 2026-12-25: "Warn them"). By his decision a different number is still saved, so nothing more is planned.
2. **A field with no planned acres, beside fields that have them, is recorded at 0 acres when the completion sends no acres.** Split
   Billing and Transfer to Invoice then both leave it off. It belongs with the phone form question already waiting for Mason (item 3 of
   `2026-12-25-spray-notice-and-completion-followups.md`).
3. **The acres on a finished job's record cannot be corrected in the app.** Undo filing is for blend tickets, and corrections are for
   field-work jobs.
4. **To add if a saved split ever becomes editable: a version sent with the save.** Today a saved split opens read-only.
5. **To decide: how a split without a source job relates to a finished job.**
6. **To align with Transfer to Invoice: the check for a deleted job.**
7. **Percents made by hand stay when a grower loses one of several fields.** The page says when the growers on such a line change, not when
   only their acres do.
8. **Picking another source job does not put the shown split out of date.** Changing the fields or acres does. A job can carry its own
   grower shares; the save always works the split out from the job picked.
9. **Acres with more than about 15 digits are saved to the nearest number the page can hold.** Older behavior; the difference is far below
   a cent.
