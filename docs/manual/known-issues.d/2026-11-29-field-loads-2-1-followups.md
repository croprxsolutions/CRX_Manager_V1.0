## 2026-11-29 — Field loads and stock (slice 2.1): follow-ups left for later slices

**Severity:** LOW–MED. **Area:** field application loads and stock (`20270318130000_field_loads_and_stock.sql`). **Status:** OPEN.
**Owner:** field application lanes (2.2, 2.5, 2.7, office lane); items marked Taha need him. **Tracked:** the slice 2.1 PR, "Follow-ups" section.

None of these is live: the release switch `field_batch_stock_enabled` stays off in production, and batch jobs cannot be created until it is on.

- **MED, pre-existing: `complete_job` replay and denied pages.** A keyed retry of `complete_job` returns before the role and Jobs-page check, as the deployed function already did. 2.1 adds only the batch refusal.
- **MED, pre-existing: sales-rep retry after a product cost change.** A sales rep's new-job retry can be refused as "changed" if a product cost changed between the first try and the retry, as the deployed `save_job` already did.
- **MED, slice 2.2: correction after a work entry.** Work entries do not exist yet. 2.2 adds the rule (crew refused, admin allowed).
- **MED, follow-on PR: customer drop-off stock (Part B).** Grower-supplied product left at a CRX site is not tracked as stock yet (#2738).
- **LOW: one false "changed since loaded" after apply.** The job edit version hash changes once when the migration applies, so a job page left open across the apply asks for one reload.
- **LOW: regenerate `src/types/supabase.ts` after apply,** then add the deferred crew-view columns in the crew screen lane.
- **LOW, office lane: the Customer vendor shows in office vendor pickers.** It is refused on purchase orders and bills, but the pickers still list it.
- **MED: re-check readers under the "Normal CRX sale" rule (#2738).** Dispatch, shortfall, Load-Out (`get_load_out_snapshot` counts orders only, not open field-job needs) and job-to-invoice transfer should be re-read now that only Customer lines skip CRX stock.
- **MED, slice 2.7 with Taha: `transfer_job_to_invoice` batch guard.** Batch jobs cannot reach completed in 2.1, so the transfer cannot run on them yet. 2.7 must route batch billing through field review together with Taha.
- **MED, slices 2.5 and 2.7: field-review close must set the review marker** that the batch completion guard checks, or batch jobs can never close.
- **LOW, at apply time: check live data.** Count live purchase orders whose text says "customer" and confirm the migration high-water mark before applying.
