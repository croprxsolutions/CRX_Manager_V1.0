# The tank lists name what was added at the tank

One migration, `20270505240000_tank_lists_show_added_products`, with its own undo. It re-creates two reads, `get_job_field_loads` (the applicator phone's list of a job's tanks) and `get_mixable_jobs` (the mixer's "Last mix" line), with one condition changed in each. No stored row, price, stock or permission changes.

## Rules

1. Both lists name the products planned on that job, as before, and every product added at the tank that is on no job's plan.
2. Such a product is in the whole tank, so each job on that tank lists it, for every mix that holds it. The spray record and the bill already had it.
3. A product planned on another job of the same tank still does not show on this one.
4. An added product that a correction took out again (0) does not show for that mix.
5. The amounts are what went into the tank, not this job's part. That is how planned products read already.
6. Who may read the lists, and everything else in them, stay.

## Proof

`node scripts/smoke/prove-tank-lists-show-added-products-real-schema.mjs` (Docker, network off), on tanks mixed and corrected with the app's own functions:

- a tank for two jobs, a product added after the first mix, a tank with planned products only, and an added product taken out again;
- each before the apply, after it, after the undo and after applying it again (the taken-out one at the end), with everything else both reads say compared;
- who may read them;
- the apply and the undo refuse, and change nothing, when either function's body, mode, owner, setting or grants are not as expected; the undo also refuses while a later migration is in the ledger;
- the time of both reads with 204 open jobs and a job with 40 tanks, beside the earlier bodies.
