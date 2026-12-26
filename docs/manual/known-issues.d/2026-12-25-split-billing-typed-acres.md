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
7. **Acres with more than about 15 digits are saved to the nearest number the page can hold.** Older behavior. It can move a line by a
   cent when the exact amount lies right at half a cent: 1.00499999999999999 acres at $1.00 is saved as 1.005.
8. **Two fields of the same name whose customers have no farm name still look alike on Split Billing and in its refusals.** The save
   bills the field that was picked, so a person who picks or removes the wrong one of the two bills the wrong grower. A farm name on the
   customer tells them apart.
