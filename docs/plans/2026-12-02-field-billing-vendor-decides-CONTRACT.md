# Behavior contract: on a batch field job, the vendor picked decides who pays

Read at `origin/staging` `84fc1cb1e` (2026-12-02), plus open PR #2769 head `17736b183` (field 2.1, not merged). Challenged once by Astra (gpt-6.2-astra high, 33 findings); dispositions at the end.

## Facts (with source)

- `src/lib/jobChemicalPayload.ts` `calculateJobChemicalTotals` leaves a line out of the job totals only when `customer_supplied` (the checkbox) is true. `JobDetail.tsx` `chemRowDefects` uses the same tick to decide whether a line bills; `toggleChemSupplied` re-prices a $0 line from the catalog when the tick is cleared.
- `src/lib/jobSourcedFrom.ts` `batchCustomerSuppliedLineNeedsVendor` / `...VendorError` encode the older rule "a ticked line on a batch job must name a vendor"; `SourcedFromControl` shows that message.
- Every sourcing path is switched off: `FIELD_SOURCED_FROM_DB_READY = false`; `jobs.stock_path`, `job_chemicals.source_vendor_id` and `vendors.is_customer_source` do not exist on staging. They arrive with PR #2769.
- PR #2769 (`20270413210000_field_loads_and_stock.sql`): batch `save_job` (~3955-4000) rewrites each sent line's `customer_supplied` from the vendor (`is_customer_source`) and forces cost and price to 0 for Customer; it derives the job totals itself (~3609, caller totals ignored) and costs a non-Customer line from a saved non-customer line or the product's current cost (`_cost_step2_job_chemicals`, ~2600-2640). The trigger `_guard_batch_job_chemical_source` (~408-445) also sets the tick from the vendor on every batch-line write. Old-path jobs keep the free tick and refuse a vendor. It requires `chemicals_source_aware: true`, which no staging screen sends yet.
- PR #2850 Sol deferred MED 1 (comment 7336678891): "batch billing follows the customer supplied checkbox, not the vendor picked".

## Decision this rests on

Mason, 2026-12-02 ("yes do all recommendations I approve"), matching Taha 2026-11-30 and Mason 2026-11-29 (#2738): on a batch job, vendor "Customer" = customer supplied = $0 cost and price, no CRX stock; any other vendor or CRX stock bills normally. The checkbox does not decide. Recorded in `docs/manual/decision-log.d/2026-12-02-field-vendor-decides-who-pays.md`.

## 1. Outcome and authority

- **Result:** the office job screen's rule for who pays matches the database's: on a batch job a line is $0 only when its vendor is Customer. This PR is preparatory and inert while `FIELD_SOURCED_FROM_DB_READY` is false; the flag-flip screen PR (which must also send `chemicals_source_aware`, the idempotency key and the expected version) delivers batch saving.
- **Smallest change (screen only, no database change):** derive once, use everywhere.
  - `withVendorDecidedSupply(rows, on, vendors)` (`jobChemicalPayload.ts`) returns the rows as they bill: on a batch job with the line sources read, vendor Customer → `customer_supplied = true` and $0 cost and price (as save_job stores it); CRX stock or another vendor → `false`; a vendor not in the list keeps its saved tick (the database set it). Otherwise the rows are unchanged.
  - `JobDetail.tsx` feeds those rows to the totals, the line checks, the save payload and the shown tick. The editor keeps the typed amounts, so switching back off Customer before Save restores a nonzero typed price; a $0 or blank price is re-priced from the catalog, the same rule as un-ticking today. A vendor the screen cannot classify leaves the row exactly as typed (never zeroed).
  - Picking a vendor sets the stored tick from it; moving a line off Customer re-prices a $0 price from the catalog (existing un-tick rule) and, on a batch job, re-costs a $0 cost from the product's current cost (what save_job does).
  - On a batch job the checkbox is read-only, labelled "set by Sourced from". The old "ticked line needs a vendor" rule and message are removed.
  - Both vendor reads add `is_customer_source` (`JobSourceVendor.isCustomerSource`). They only run with the flag on.
  - Old-path jobs and the crew screen: unchanged.
- **Files:** `src/lib/jobSourcedFrom.ts` (+test), `src/lib/jobChemicalPayload.ts` (+test), `src/pages/JobDetail.tsx`, `src/components/jobs/JobDetailOfficeAdditions.tsx` (+test), this contract, a decision-log entry.
- **Who / enforcement:** unchanged. save_job (admin or allowed sales rep) and the trigger in #2769 are the authority and overwrite any tick or Customer amount the screen sends.

## 2. State and failure

- **Existing rows:** no batch job exists anywhere (column not built; switch off). Old-path rows keep their tick; the derivation never runs for them. A free-text `vendor` "Customer" on an old line has no effect (only `source_vendor_id` is read).
- **Line sources not read / read failed:** the derivation is off and the saved ticks (set by the trigger) stand; save is already blocked by `sourceReadBlocksJobSave`.
- **Vendor list missing a saved vendor:** that line keeps its saved tick (correct, trigger-derived).
- **Timing / retry / two users:** pure screen state, derived at render, so any order of async reads gives the same result once they land; no new write, key or lock.

## 3. Delivery

Screen-only PR into `staging`; inert until #2769 lands and the flag turns on. Touches different hunks of `jobSourcedFrom.ts` from #2769.

## 4. Proof cases

1. Batch: vendor Customer + box off → line $0, payload `customer_supplied: true`, cost/price 0. (unit test; real save_job run)
2. Batch: other vendor + box on → billed at its price; payload `customer_supplied: false`. (unit test; real save_job run)
3. Batch: CRX stock (no vendor) with a stale tick → billed; a plain line unchanged. (unit test; real save_job run)
4. Old path: the tick decides as before; rows untouched. (unit test; real old-path save_job run)
5. Real database (local Docker, #2769's prover, production baseline + staging migrations + #2769): the rows built by this PR's helpers saved through batch `save_job` as admin store exactly what the screen predicted, job totals included.

## Astra challenge dispositions (2026-12-02)

- **Corrected:** 1 (leaving Customer re-costs from the product's current cost on batch jobs); 2, 3, 22, 33 (derive at use instead of syncing a stored tick; a known null vendor resolves to CRX stock); 4 (Customer rows carry $0 cost and price into checks and payload, like save_job); 12 (mapping tested on both reads); 18 (derivation off until the line sources are read); 26 (outcome restated: preparatory; activation is the flag-flip PR); 32 (real save_job run added).
- **Disproved / unchanged by this PR:** 5 not a new decision: Mason 2026-11-29 (#2738) already says Customer = $0 cost and price, others normal pricing including existing zero rules. 23 settled by the existing un-tick rule (catalog re-price after a saved $0) plus the editor keeping typed amounts before Save. 10, 11: a vendor the screen cannot classify keeps the database's tick, so nothing bills differently from the saved state. 14, 15: authority unchanged (save_job admin/sales rep only; crew does not reach batch save_job; crew screen untouched).
- **Targeted re-check (Astra high, 10 findings):** 7 corrected (an unclassifiable vendor no longer zeroes the row). 2 refuted: re-pricing a $0 price when a line becomes billable is the existing un-tick rule ("a stated $0 included", `toggleChemSupplied`), now applied the same way to the vendor switch; contract wording fixed. 9 refuted: `chemLineBillingHazard` reads only quantity, rate and units, never price or the tick. 8 refuted: both loaders query `is_customer_source` and map it to a boolean; a missing column fails the read (list unavailable). 10 settled by the observed save_job run (below). 1, 3, 4, 5, 6 accepted as a display-only deferral: on a batch job save_job always derives cost itself (saved same-product line, else catalog) and stores the job's total cost; the screen's admin Total Cost is an estimate, as for every batch line today. Price, who pays and the stored totals are unaffected. Owner: the flag-flip PR (show the server's cost if exact admin cost parity is wanted).
- **Out of scope, owned by the flag-flip / #2769 lanes (pre-existing code, not changed here):** 6-9 (price and cost authority, rounding), 13, 27 (new-job setting read), 16 (other writers of money columns), 17 (archived-vendor reuse), 19-21, 24, 25 (read races, page sizes, stale forms, retries), 28-31 (legacy rows at activation, Customer-name collision, rollback, edits after loads/invoices). Listed in the PR body for those owners.
