## 2026-12-07 — A batch job's customer may change after a tank is mixed (field lane A)

**Decision (Mason, in the field application orchestrator chat, 2026-12-07).** Asked whether a job's customer change should be refused once a tank has been mixed for it, he replied, quoted exactly: "a3: no office and admin and reps need to be able to edit all pf that plans chsbge and need to be able to edit".

**Meaning.** No lock. Office, admin and reps may change a batch job's customer, and the rest of the plan, after a tank is mixed. The share-customer variant (decision 37) is moot.

**Effect.** Migration `20270419210200_field_batch_save_keeps_lines.sql` (PR #3303) adds no customer lock; Sol's screen-branch item 3 (the tank was mixed for the old farm) is accepted. The tank screens, the spray record filed at close (`close_field_job`) and the job invoice all read the job's current customer, so they show the new farm. Two things do not follow the change: a line marked Customer counts as the new farm's own product, and a `VENDOR_USED_FOR_ANOTHER_CUSTOMER` flag stored on an earlier tank input is not recomputed.
