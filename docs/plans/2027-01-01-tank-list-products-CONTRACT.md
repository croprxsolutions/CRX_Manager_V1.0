# The tank lists name what was added at the tank

One migration, `20270507000000_tank_lists_show_added_products`, with its own undo. It re-creates two reads, `get_job_field_loads` (the applicator phone's list of a job's tanks) and `get_mixable_jobs` (the mixer's "Last mix" line), with one condition changed in each. Two screens word the new rows. No stored row, price, stock or permission changes.

## Rules

1. Both lists name the rows tied to that job, as before, and every row tied to no job. The mixer makes such a row with "Add a product". It is usually a product on no job's plan, but it can also be one that a job on the tank plans.
2. Such a product is in the whole tank, so each job on that tank lists it, for every mix that holds it. The spray record and the bill already had it.
3. A row tied to another job of the same tank still does not show on this one. So when two jobs plan the same product, each lists its own row only.
4. An added product that a correction took out again (0) does not show for that mix. A planned product corrected to 0 still shows, with 0, as before.
5. **Amounts.** A planned row's amount is this job's part. An added row's amount is for the whole tank. The phone says so: "Gamma 1 gal added to the whole tank" beside "Alpha 2.5 gal mixed, 0.25 gal/ac". It knows from the tank's own read, which it already asks for its size. A missing rate is not enough to go by, because a planned line can have no rate. When the tank cannot be read (a job on it is billed, or the read fails), the phone says "mixed" for both. So it does when this job's planned row without a rate and an added one are the same product and amount, as its list cannot tell them apart.
6. The mixer's "Last mix" line gives a planned product's rate, now always as per acre, also when the office saved a bare unit. A product with no rate, or one corrected to 0, shows the amount that went in, as "1 gal mixed", where it showed a bare name.
7. What a tank carried in from the one before is in neither list. Nothing stores it as a row of the mix today, so the filter for it changes nothing that shows.
8. Who may read the lists, and everything else in them, stay. One thing those people could not read before: on a shared tank with one job already billed, the other job's applicator, and any applicator on the open job list, now also see the name, amount and warehouse of what was added. There is no price, customer or job in it, and it is in their own tank.

## Proof

`node scripts/smoke/prove-tank-lists-show-added-products-real-schema.mjs` (Docker, network off), on tanks mixed and corrected with the app's own functions:

- a tank for two jobs, a product added later by a correction, a tank with planned products only, two jobs that plan the same product, a product added by hand that the other job plans, and products corrected to 0;
- each before the apply, after it, after the undo and after applying it again (the corrected ones at the end), with everything else both reads say compared;
- who may read them, also with one job of a shared tank already billed;
- the apply and the undo refuse, and change nothing, when either function's body, mode, owner, setting or grants are not as expected; the undo also refuses while a later migration is in the ledger;
- the time of both reads with 208 open jobs and a job with 40 tanks, beside the earlier bodies.

The screens: `applicatorPhoneApi.test.ts` and `MixerJobList.test.tsx`.
