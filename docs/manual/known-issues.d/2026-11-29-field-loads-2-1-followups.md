## 2026-11-29 — Field loads and stock (slice 2.1): follow-ups left for later slices

**Severity:** LOW–MED. **Area:** field application loads and stock (`20270413210000_field_loads_and_stock.sql`). **Status:** OPEN.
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

Sol round 2 (2026-11-30, clean) notes, none blocking:

- **MED, slice 2.5: batch blend-ticket application records check the Jobs page only.** Mason's rule (2026-11-30): require BOTH the Jobs and Blend Tickets pages.
- **MED, own follow-up PR (Mason 2026-11-30): reordering two lines of the same product can swap their saved costs** (what CRX paid, not the customer price).
- **MED: count units ("Ea", "Unit") are not refused on load inputs;** no screen sends them today.
- **SKIPPED by Mason (2026-11-30): a brand-new product's first load can race an admin unit change in the same moment;** the unit-history guard closes it after the first movement.
- **MED: the carried-mix concentration in the load summary uses fresh gallons only;** review display, stock is right (slice 2.5).
- **MED: the mixer picker hides a carry whose job was invoiced, but confirm still takes it** (mixer screen).
- **MED: two confirmations on one rig at the same instant can pick the wrong latest load for a carry.**
- **MED: extra unplanned products do not raise the mix-differs flag;** they are still saved and drawn (slice 2.5 review checks).
- **MED: a load line drawn from two warehouses cannot be corrected** (refused and rolled back).
- **MED: adding the same product in an equivalent unit (fl oz after gal) is refused as a duplicate** (refused and rolled back).
- **MED, at apply time: apply in a quiet window;** a job save during the apply can deadlock and one side retries, nothing half-commits.
- **LOW: the stock ledger popup leaves the reference column blank for field-load rows** (office lane).

New in Sol round 3 (2026-11-30, clean), none blocking:

- **MED: a correction sent without its line ID can pick the wrong earlier line** when the same product has a CRX line and a Customer line at different rates and warehouses, so stock can be credited to the wrong source. The field screens should always send the line ID; the database should refuse the ambiguous case (slice 2.2 or the mixer screen).
- **MED: a correction sent without its line ID drops the recipe-line link** on the new revision (same fix as above).
- **MED: adding product to a load after its leftover was carried into the next load changes the next load's mix readout** (review display; stock is right).
- **MED: a confirmation waiting for the rig lock does not recheck that the applicator is still active** when it resumes.
- **MED, office lane: the Customer vendor can be added to a product in Product Master** and become its preferred supplier while batch mode is off.
- **MED, at release: the frontend needs this migration applied first** (it reads `stock_path` and the new chemical columns). The release flow already applies migrations before the code merges.
- **LOW: `Job.stock_path` is required in the type, but the crew read leaves it out.**

Mason, 2026-11-30, on the Sol round 2 notes: also skipped the archived-vendor reuse note (per-job rule, settled at Luna r2). The apply-in-a-quiet-window note stays in the PR's release steps. A batch blend-ticket record filed before any load now warns (decision-log 2026-11-30-pr2769).

New in Sol round 5 (2026-11-30, clean), none blocking:

- **MED, before the switch is turned on: the current job editor does not send `chemicals_source_aware`,** so a new-job save would fail with the batch switch on. The switch stays off until the field screens ship (slice 2 release batch).
- **MED: a correction can move a draw to a different warehouse** when the request's warehouse differs from the confirmed snapshot (the mixer screen should send the snapshot warehouse; the database should prefer it).
- **MED, mixer screen: the first-load picker has no planned mix for a mixer not assigned to the job,** because crew access can hide that job's recipe lines.
- **MED: the carry preview and confirmation can pick different loads** when an older load has an unclaimed carry and the newest ran dry.
- **MED, slice 2.2: a first load leaves a scheduled job as scheduled** (it should move to in progress).
- **MED: load reads check the job's own invoice but not an invoice linked through its blend ticket,** and a changed retry checks its receipt before rechecking load access.
- **LOW: the migration's two file-wide review exemption markers cover every function in the file;** narrow them when the file is next edited.

## Taha review of a46ae0e (2026-11-30)

- **Fixed here (MED 1):** `complete_job` now takes the PO/stock advisory lock before its hold-sync trigger locks stock rows, so a booking completion cannot deadlock with PO receiving or a batch load. Proof case `T1-receive-vs-booking-completion` forces the overlap 10 times.
- **Open before the switch turns on (MED 2, switch-on only):** after a load, a batch job's `job` hold and the purchasing plan still count the full planned demand while on-hand has already dropped, so the plan can re-buy what was loaded until field review closes the job (2.5/2.7). Needs either load-aware holds and demand, or Mason's explicit acceptance. Does not affect production while `field_batch_stock_enabled` is off.
- **Stamp (LOW 3):** below staging's newest; merge-time restamp per ship.md 4b.

## Sol round 6 (2026-11-30, head 83f4ba472): clean, MED notes

No BLOCKER/HIGH. Its 21 MED notes repeat or extend the earlier ones. New or sharpened items for the 2.2-2.7 slices:
- batch application record checks Jobs only, not Blend Tickets (already planned for 2.5: both pages)
- changed-key retry on a load writer can return the saved response before the load-scope check
- tablet load reader ignores live invoices linked through blend tickets (writers refuse correctly)
- load writers check eligibility before waiting for the rig lock
- carry composition divides by fresh gallons only; a consumed carry's composition follows later adds to its source
- leftover picker and confirmation can choose different sources; rig order uses transaction start time
- an all-carry load (no fresh input) is refused
- correction matching: CRX vs Customer rows at different warehouses, warehouse override on a matched snapshot, and a two-warehouse line refused
- top-up merge compares raw unit spelling; the dry-product check uses raw spelling, conversion uses normalized
- an unplanned extra product does not raise `MIX_DIFFERS_FROM_RECIPE`
- the blend-ticket warning treats a load corrected to zero as a load
- the purchasing plan counts loaded demand again (same as Taha's MED 2, open before the switch turns on)
- turning the switch on needs the Job Detail screen to send `chemicals_source_aware` (slice 2.3+)
- the proof skips later-stamped staging migrations until the merge-time restamp

## Sol round 7 (2026-11-30, head 65e6ceaf8)

- **Fixed here (HIGH):** a sales rep could file another salesperson's approved batch blend ticket as an application record (which then locks that ticket). The batch path now applies the invoice rule from `20261015130000`: a rep files only their own or an unassigned ticket; admins are unrestricted. Proof case `R7-rep-own-ticket`.
- **Pre-existing, follow-up:** the deployed `at_completion` path (`_create_app_record_from_bt_replay_impl_20261015`) still admits any admin or sales rep with no own-name test. Not changed here, because it is the deployed body this PR pins.

## Sol round 8 (2026-12-01, head 9ec78332d)

- **Fixed here (HIGH):** the batch filing path now refuses a deleted blend ticket (`BLEND_TICKET_DELETED`), like the base writer. Proof case `R8-deleted-ticket`.
- **Fixed here (HIGH):** a batch job with sprayed acres recorded can no longer be cancelled or deleted before its load is entered (`JOB_HAS_SPRAYED_ACRES`). Mason chose to block (2026-12-01). Proof case `R8-sprayed-cancel`.
- **Fixed here (Sol MED, Codex App P2 on 4b405e3d0):** filing now locks the job row before the ticket, the order Undo Filing uses, so the two no longer deadlock. Proof case `CX-file-undo-lock-order`.
- **Fixed here (LOW):** the migration doc now names the three-argument Undo Filing RPC and its browser caller.
- Most MED/LOW notes repeat the items above. New ones, all switch-on or later-slice work:
  - a source-aware batch job save has no rep ownership check (the current screen does not send the batch-save marker), slice 2.3+
  - an Undo Filing whose reply was lost before deploy cannot replay its old key after deploy (intent mismatch; the record is already removed)
  - batch filing does not repeat the same-customer stock check when a job's customer changed after the ticket was linked (needs a source-aware job edit)
  - the mixer picker reports acres left without subtracting Applied Info acres (slice 2.2)
  - the blend-ticket warning can check a stale job if the ticket is relinked after the screen loads
  - the stock ledger and load inputs check revision and load IDs separately, not as a pair (no writer sends a mismatched pair today)

## Sol round 9 (2026-12-01, head fce389efc)

- **Fixed here (HIGH):** a batch job with a filed blend ticket could still be cancelled or deleted before its load. Mason (2026-12-01): block cancel/delete once any work is recorded (load, sprayed acres, or filed ticket). Proof case `R9-filed-ticket-cancel`.
- **Fixed here (LOW):** the migration's caller note now names Undo Filing's browser caller.
- New MED notes, all switch-on or later-slice work (the rest repeat earlier rounds):
  - filing now locks the job before the ticket (Codex App P2), so a filing racing a ticket relink can fail one side and need a retry; nothing half-commits
  - a typo in a late leftover entry on an ended job cannot be corrected through the screens (slice 2.2 correction flow)
  - a count-stock product (`Ea`) can be entered on a load as a fraction (mixer screen should send whole items; same family as the count-unit note)
- **Fixed here (Codex App P2 on a7487492e):** a blend ticket on a cancelled or deleted batch job can no longer be filed (`BATCH_JOB_ENDED`), the mirror of the cancel guard. Proof case `CX-ended-job-filing`.

## Sol round 10 (2026-12-01, head 7de9609cb, CLEAN)

- No BLOCKER or HIGH. Most MED/LOW notes repeat earlier rounds. Two new MED notes, both switch-on or later-slice work:
  - a paper blend ticket that is not linked to its job, filed for work already entered as a load, takes stock again (double count); the filing screen should match it to the job, or the field-review close should flag it
  - add-to-load looks up a stored recipe-line ID against the live recipe, and an office save that only edits notes can renumber those lines; key load lines to a stable line ID (slice 2.2+)

## Sol round 11 (2026-12-01, head 17736b183, CLEAN)

- No BLOCKER or HIGH. Its 26 MED and 7 LOW notes repeat earlier rounds except these, all switch-on or later-slice work:
  - **MED:** filing locks the job then the ticket, while the existing invoice RPC locks the ticket then the job, so filing and invoicing the same ticket at the same moment can roll one side back for a retry; nothing half-commits
  - **FIXED by #2886 (merged to staging 2026-12-02), was MED, slice 2.3+:** the dormant source selector (`src/lib/jobSourcedFrom.ts`) treated every vendor-sourced line as free. `customerSuppliedFromSourceVendor` now makes only the Customer vendor $0, matching the "Normal CRX sale" rule; see the RESOLVED note below. Nothing left to do.
  - **MED, mixer screen:** the load converter accepts a rate unit such as `gal/ac` as `gal`; the mixer screen should send total units, and the database should refuse rate units
  - **LOW:** `.claude/schema-registry.json` names the input conversion constraint `field_load_inputs_check1` and omits the water-versus-finished constraint; it is regenerated from the live schema after the apply
  - **LOW:** the stock-sign parity test feeds a `field_load` row with no location, which the database refuses, so its parity loop never compares a valid field-load row
- **Fixed here (LOW):** the migration header and two schema comments now carry the restamped ID `20270413210000`.

## Sol round 12 (2026-12-03, head bd119819d, CLEAN)

- No BLOCKER or HIGH. Its 26 MED and 6 LOW notes repeat earlier rounds except these two, both switch-on, mixer-screen work:
  - **MED:** a leftover flagged `LEFTOVER_EXCEEDS_TANK` (for example 120 gallons recorded from a 100-gallon tank) is still claimed in full as carry by the next confirmation and used in its mix; the next load should cap or refuse a flagged carry
  - **MED:** the load converter normalizes `fl. oz` to `fl oz` while the seeded conversion row normalizes to `oz`, so `16 fl. oz` saves with a missing-conversion flag and takes no stock; the mixer screen should send a supported unit, and the converter should treat the spellings alike

## Taha review of #2769, MED 1 screen half (recorded by slice 2.2, 2026-12-03)

- **RESOLVED by #2886 (merged to staging 2026-12-02):** Taha flagged that the dormant job source selector (`src/lib/jobSourcedFrom.ts`) let a line ticked "customer-supplied" pair with a distributor vendor. #2886 made the vendor decide: `customerSuppliedFromSourceVendor` sets the tick from the vendor (only the Customer vendor is $0; CRX stock or any other vendor bills), used by `jobChemicalPayload.ts` and `JobDetail.tsx`. That matches the database half (batch `save_job` and the `job_chemicals` source trigger). Nothing left to do.

## Sol round 7 on #3027 (slice 2.2), MED and LOW findings deferred (2026-12-03)

Sol's four HIGHs and the applicator-snapshot MED were fixed in #3027. These were logged instead (Mason, 2026-11-24: fix real money, stock, data or security bugs; log the rest for follow-up PRs). Everything here is behind the batch switch (`field_batch_stock_enabled` off in production).

- **MED, mixer picker:** the 2.2 mixer job picker needs a job assignment or dispatch; 2.1 listed every open batch job for an active mixer, so a mix-site account with no spray assignment sees none.
- **MED, mixer previous load:** the reader now returns the chosen job's latest load (full object) instead of the rig's latest load with `rig_last_load.mix`; the first pick on a new job can show no previous load while it shows carried gallons.
- **MED, mixer acres left:** extra-field spraying reduces the acres the mixer reader proposes for planned fields.
- **MED, combined pass + gauge write:** skips the rig lock the standalone gauge writer takes before choosing the latest load, and skips its shared-load invoice check.
- **MED, load-correction retry:** a retried correction that already committed can get the admin-only refusal if a pass linked the load in between (the admin check runs before receipt lookup).
- **MED, note-only extra acres:** a note-only extra cannot carry the sprayed acres; the office links a zero-acre placeholder.
- **MED, duplicate warning after "kept":** a new duplicate of a pass already marked kept can lose its warning in the review list.
- **Fixed in #3027 (Codex App P2), was deferred MED, proof after adding an extra's field to the plan:** a field sprayed only as a saved extra now shows once on the proof, as its sprayed row with the stored payer. Prover case 8 `later_planned_owner_proof` failed first (run42), passes fixed (run45).
- **MED, late paper entries:** price snapshots read prices on the keyed day but are dated the spray day.
- **MED, crew catalog removal:** deleting a crew member who appears on a batch pass is refused by the old-path guard (`FIELD_WORK_RPC_REQUIRED`) instead of clearing the live reference.
- **LOW, note-only label:** `AppliedRecordsManager.tsx` reads `extra_field_note`, but its query omits it.
- **LOW, prover replay:** the real-schema prover skips later staging migrations whose files are already present locally, so it can pass on an incomplete schema.

## Sol round 8 and Taha's review of #3027 (slice 2.2), MED and LOW findings deferred (2026-12-04)

Sol round 8's four HIGHs, Taha's two HIGHs and his two MEDs were fixed in #3027, as were Sol r8's carried-only price snapshot MED and its loose `resave_fill` prover assertion LOW. Sol r8 MEDs that repeat round 7 (mixer picker, mixer previous load, mixer acres left, combined pass + gauge write, load-correction retry, note-only extra acres, duplicate warning after "kept", late paper entries, crew catalog removal) and the two round 7 LOWs stay listed above. Everything here is behind the batch switch (`field_batch_stock_enabled`, off). New items:

- **MED, proof acreage for a rained-out job:** a loaded job ended unsprayed with no pass and no acre closure can show the field's full acreage on the proof, because the proof reader falls back to field acres; the legacy invoice transfer is blocked for batch jobs, which limits the customer path.
- **Fixed in #3027 (Sol r10 HIGH 2), was MED, filed ticket vs "Ended unsprayed":** a job whose blend ticket is filed but whose passes were never entered can be ended unsprayed, contradicting the filed ticket.
- **MED, carry conversion blocker:** when Job A closes with an ingredient missing its stock-unit conversion and Job B uses A's carry, B is told to correct A's load, but load correction refuses loads on completed jobs.
- **MED, zero carrier rate:** a pass that snapshotted a zero carrier rate keeps it after the job's rate is fixed and the pass re-saved (`COALESCE`), so carried mix still blocks close.
- **MED, shared load after one job closes:** when two jobs share a load and one closes, adding product to or correcting that load for the job still spraying is refused.
- **MED, kept pass invalidates a closure:** marking a pass kept updates its timestamp, so an earlier unchanged acre closure is rejected at close while the reader still shows it closed.
- **MED, zero-acre close message:** a job with no spraying and no confirmed load is told to use Ended unsprayed, which needs a confirmed load; cancellation is the working path.
- **Fixed in #3027 (Sol r10 HIGH 3), was MED, extra field under another grower:** the legal record for a linked extra field belonging to a different grower is filed under the job's primary customer, so the customer logbook lists it under the wrong grower.
- **MED, applied-records panel:** `AppliedRecordsManager.tsx` still lists and totals a pass removed in review.
- **LOW (Taha 5), apply preflight:** the preflight counts overloads but does not md5-pin the seven re-created objects (`correct_field_load`, `get_mixable_jobs`, `_refuse_cancel_or_delete_loaded_job`, `_field_load_carried_mix`, `get_job_proof_data`, `recompute_job_applied_acres`, `jobs_crew`), so a staging change to one before apply would be overwritten; pin them as 2.1 did.
- **LOW (Taha 6), correction replay and cancel code:** the `correct_field_load` replay no longer re-checks job open/invoiced (no write follows), and the cancel/delete guard now says `JOB_HAS_FIELD_WORK` where the 2.1 prover (`prove-field-loads-and-stock-real-schema.mjs`) still expects `JOB_HAS_SPRAYED_ACRES`; update the 2.1 prover expectation.
- **LOW (Taha 7), fractional-cent catalog price:** `_field_work_price_cents` refuses a crew pass save when a catalog price has fractions of a cent, which the crew cannot fix from the field.

## Sol round 9 on #3027 (slice 2.2, 2026-12-04, head 611dcbe98, CLEAN), new MED findings deferred

No BLOCKER or HIGH. Its other MED and LOW notes repeat the round 7 and round 8 lists above (and Taha LOW 5 and 6). New items, all behind the batch switch:

- **Fixed in #3027 (pre-approval review H2), was MED, failed unit conversion in the fallback dose:** with no carrier rate, a planned rate whose unit cannot convert to the input's unit (2 lb/ac against a gallon input) falls through as the bare number instead of blocking close.
- **Fixed in #3027 (pre-approval review H1), was MED, fallback rate across warehouses or vendors:** two input lines for the same product from different warehouses with different input units can still each contribute the planned rate when the pass has no carrier rate.
- **MED, later add changes an earlier carry:** product added to load A after load B took carry from it changes what B's carry is recorded as containing.
- **Fixed in #3027 (Sol r10 HIGH 1), was MED, crew edit undoes an office removal:** an applicator who edits a removed pass while the job is open clears the removal.
- **MED, note linking skips the editor ownership check:** a rep who neither created the job nor entered the note-only pass can link it to a field.
- **MED, zero-planned-acre field counted as answered:** a planned field saved with zero acres and no pass or closure does not block close.
- **MED, substitute misses load-time price capture:** extra Y used as a substitute for recipe product X before the first pass is skipped by the load-add capture.
- **MED, restored pass can miss a carried price:** removing a pass and editing its segments without changing field, date or acres can leave a carried product without a price snapshot.
- **MED, retry after the receipt expires:** a phone retrying a committed pass save after the idempotency receipt expires can create a second pass.

## Pre-approval review for Taha on #3027 (slice 2.2, 2026-12-04), MED and LOW findings deferred

Its H1 and H2 were fixed in #3027 (marked above). These were logged with no code change. Items marked "pre-apply count" need a staging and live row count before the migration is applied.

- **MED (M1), gauge carry without the rig lock:** the gauge path in `save_field_work_pass` marks a load carried without 2.1's rig (vehicles) lock, so a load confirmed on that rig at the same moment can orphan the carry (same root as the round 7 "combined pass + gauge write" item).
- **MED (M7), undecided duplicates at close:** close files passes flagged as duplicates that have no kept/removed decision. Whether close should wait for each decision is a business choice for Mason.
- **MED (M9), replay after a permission change:** `save_field_work_pass` checks the active applicator and rig, and `correct_field_load` checks admin-only-once-linked, before the replay lookup, so a retry of a committed save can fail instead of returning the saved result (extends the round 7 "load-correction retry" item).
- **MED (M10), no backfill for pre-2.2 batch rows (pre-apply count):** a pass with zero or two-plus field children gets stuck, and a scheduled batch job that already has a load link cannot be ended unsprayed.
- **MED (M11), cancel/delete guard narrowed (pre-apply count):** `_refuse_cancel_or_delete_loaded_job` no longer refuses on `jobs.applied_acres > 0`, or on a manual-only record with no field child.
- **MED (M6), fractional-cent price refusal reaches 2.1 (pre-apply count):** the refusal also rolls back 2.1 `confirm_field_load` and `add_to_field_load` for batch jobs, through any tier, even after a snapshot exists. Count products with non-whole-cent tier prices first.
- **MED (M4), customer proof:** `'closed'` is missing from the `acres_source` union in `src/lib/proofNotification.ts`, and batch proof products come from the recipe, not the loads.
- **LOW, shared types:** `JobAppliedRecord` lacks `carrier_rate_gpa`; `FieldWorkMutationResult` lacks `applied_acres` and `extra_field`.
- **LOW, contract wording:** contract item 16 says the pass carrier rate is never re-read, but a re-save fills a NULL from the job.
- **LOW, dead check:** the "named extra needs an active pass" check in `save_field_work_pass` can never fire.
- **LOW, all-zero corrections:** a pass whose inputs were all corrected to zero files `product_data = []`.
- **LOW, start time:** `start_at` has no time bounds.
- **LOW, restore by another office user:** an office user other than the remover can restore a removed pass.
- **LOW, crew and rig not tied:** crew and rig IDs on a pass are not checked against the job's crew or the load's rig.
- **LOW, restricted-use prompt replay:** `save_restricted_use_state_prompt` has no replay re-check under lock.
- **LOW, deferred triggers on a move:** the deferred triggers check only the destination parent when a row moves.
- **LOW, close cost:** `_field_work_pass_products` runs three times per pass at close, and the stock lock is taken even when no status changes.
- **LOW, error codes:** some idempotency errors lack ERRCODE 22023.
- **LOW, hard delete:** hard-deleting a batch job with reviews, closures or snapshots fails with a raw error.
- **LOW, mixer reader:** `get_mixable_jobs` `acres_left` and `rig_last_load` are inaccurate (no caller yet).
- **LOW, first-pass removal date:** if the first pass is removed, `field_price_captured_on` keeps its date.
- **LOW (Taha delta review 2026-12-04), global status lock on every pass save:** `save_field_work_pass` and `set_field_job_done` always take advisory lock 73492009, even when the job status does not change, so pass saves queue behind receiving and load confirms. Take it only while the job is still `scheduled`, as the load-link trigger does. Slow, not wrong: no money or stock effect.

Astra r1 review of PR #3027 (2026-12-04, e16812062): items checked against the code and left for later. Fixed in this PR: the filed-tank overdraw on a later save or restore, a blank pass rig, one product split into two lines by unit, linking a removed note, and clearing Job done starting a job.
- **MED, "no leftover" on carried-in mix:** the dry-load `none` leftover choice checks only fresh water, so carried-in mix can go unaccounted for in the tank count. The filed dose is unaffected.
- **MED, pass before its load:** nothing compares a pass's start time with when its load was first confirmed, so a pass can be dated before its tank was mixed.
- **MED, restricted-use answer shape:** `rup_values` is only checked to be an array before it is copied to the legal record.
- **MED, edits re-read crew and clear omitted details:** each edit re-reads crew names from today's roster and refuses inactive members; weather, notes and restricted-use answers left out of an edit are cleared.
- **MED, proof payer after a split change:** with no `job_field_shares` row, the proof uses today's `field_billing_defaults`, so a later split change moves the field to another customer's proof (same as the live legacy branch).
- **MED, carried substitute price:** an admin correction that adds a substitute to an upstream tank does not capture a price snapshot for the downstream job; its close can file that product with no frozen price.
- **MED, closure order:** `closed_at` and `updated_at` are transaction-start times, so a near-simultaneous edit can order an older closure after a newer report.
- **MED, prompts before the first pass:** crew cannot read restricted-use prompts until a pass exists on the field.
- **LOW, history depth:** revision and carry-chain lookups stop after 100 steps.
- **LOW, proof before close:** the proof's no-pass fallback uses the catalog acreage, not the planned acres, and a removed extra does not hide it.
- **LOW, archived extra field:** crew attach does not check that the extra field is still active (the picker does).
- **LOW, office-only recheck:** the post-lock recheck uses the general access helper, which also allows the assigned applicator.
- **LOW, scope leak in validation:** the missing-segments check reads the supplied record before the ownership check.
- **LOW, carrier rate not in the work reader:** `get_field_job_work` omits the pass carrier rate that drives the close checks.
- **LOW, blank vs zero acres left:** `reported_acres_left` shows 0 when nobody answered.
- **LOW, contract proof 15:** the contract still says a dry load closes; the prover already expects the measured-dose refusal.

Astra r2 review of PR #3027 (2026-12-04, 0470c3224): fixed in this PR, in two rounds of fixes: a pass with no carrier rate on a tank a closed job used; closing a job whose load input drew no stock; a per-acre unit on a load input (now refused); close building the product list three times; a tank used only through carry-over left correctable; a planned field turned extra by an edit filing under the job customer; the extra payer read without a lock on the field split; a gauge recorded on another rig's load; a kept review surviving a load, applicator or rig change; a closure larger than the unsprayed planned acres; closures on unplanned fields lowering mixer demand; a job ended unsprayed holding its carry source tank; a service added after the first spray with no frozen rate; the work reader showing catalog acres for unplanned extras; open and filed spray records in different shapes; filed weather mixing start and end readings and dropping sources; a blank legal `total_volume`; non-ISO start times; closed jobs showing close blockers. Mason decided (2026-12-05) that the field's normal billing split decides an extra field's payer and that crew edits keep no history (`docs/manual/decision-log.d/2026-12-05-pr3027-astra-r2-extra-payer.md`). Left as is:
- **LOW, legal record reads the applicator license and RUP flag at close:** same as the legacy writer (20260707050000); the filing moment is the record's snapshot.
- **LOW, `latest_mix` shows only the job's own fresh inputs:** by design, it is the job's recipe for the mixer to repeat, not the tank contents.
- **LOW, the extra payer lock has no two-session race test:** the save share-locks the target and planned field rows that split writers lock FOR UPDATE; proven by reading, not by a race run.

Sol r15 review of PR #3027 (2026-12-05, e95cc17c7). Fixed in this PR: a late paper pass now records its own carrier rate; adding to a tank is refused once a closed job filed a dose from its carry-over; a zero pass rate is repaired on re-save; a per-acre unit hidden by an invisible character is refused; the work reader returns the pass carrier rate. HIGH 1 and 2 (another rep's job) are Mason's business rule (`docs/manual/decision-log.d/2026-12-05-pr3027-sol-round15.md`). Left for later, each checked against the code:
- **MED, unsprayed or unused loads with a failed unit conversion:** Ended unsprayed, and close for a tank no positive pass used, release the hold without the stock-unit check.
- **MED, late retries:** a retry after the 24-hour receipt expiry saves a second pass; a committed retry can be refused once the load, rig, applicator or plan changed.
- **MED, office-only recheck after a role change:** the post-lock recheck uses the general access helper.
- **MED, combined gauge write:** omits the rig lock and shared-load invoice check that the standalone gauge action takes; `none` is accepted with carried-in liquid.
- **MED, closure timing:** a kept review moves the timestamp a closure is compared with; closure and edit timestamps are transaction-start times.
- **MED, frozen prices:** a late paper pass freezes today's price with the spray date; a removed first pass keeps its capture; a service changed after first spray keeps the first service's frozen rate; a carried substitute added by correction after the pass can reach close unpriced.
- **MED, note-only acreage and link editor check:** a note-only pass saves zero acres; office link skips the editor-ownership check (allowed by Mason's Jobs-access rule).
- **MED, legacy data:** a pre-migration pass with several field rows, a load linked before the status trigger, or a manual-only pass with no field row can strand a batch job.
- **MED, mixer worklist:** unassigned mixers lose open jobs; a first fill shows carried gallons without the prior load's mix.
- **MED, customer proof:** a rained-out job shows full field acreage; a tank substitute leaves the planned product on the proof.
- **MED, legacy Applied Records panel:** still shows and counts removed passes.
- **LOW:** the note-only label omits the note; reader shows 0 for an unanswered acres-left and points a load-less job to Ended unsprayed; mutation response types omit `applied_acres`/`extra_field`; deferred checks see only the destination of a moved row; routine saves take the global stock lock; preflight counts overloads without pinning bodies; prover lacks a close-first upstream-add race and does not assert booking balances; the contract still describes the recipe-rate fallback.

Sol r16 and Astra r3 review of PR #3027 (2026-12-05). Fixed in this PR: split-job crews write only their own open fields and mark ready only when every field was theirs; a same-field, same-day pass stays flagged and blocks close until the office keeps or removes that pass itself (Luna r17 tightened this: keeping the other pass no longer clears it); close refuses a tank with more than 100 carried-in tanks or corrections behind it; extra-field eligibility honors a planned field's job shares; the office note link takes the field locks; a source correction or addition is blocked only by a closed job that filed a dose from the chain; the office can name a since-deactivated applicator, rig or crew member; the mixer computes acres left field by field; a re-saved rate clears a kept review; a zero load input freezes no price; caller and rig are re-checked after lock waits; a field that left the plan keeps its reported acres closable and its closure retry returns the receipt; a legacy field row must name its field; pre-2.2 passes have an unknown entry source. Checked and not changed: the extra-field picker's owner fallback (contract line 60 allows it); `recompute_job_applied_acres` was already revoked from signed-in users (20260705150000); `get_job_proof_data` kept its existing `extensions` search path. Not covered by the prover: the 100-link refusal (needs a 101-tank fixture) and the lock-wait rechecks (need race fixtures).

Luna r17 review of PR #3027 (2026-12-06). Fixed in this PR: keeping one of two same-day passes no longer clears the other; Ended unsprayed refuses a load holding a stocked product with no stock-unit conversion; the migration refuses to apply if a batch job already has sprayed passes from before 2.2; a load-correction retry gets its saved result even after a pass linked the load; only the customer's own price tier must be whole cents; a job ended unsprayed shows no applied acres on its proof; a remaining-acres closure is stamped after its lock waits; the combined pass-and-gauge save refuses a load shared with an invoiced job; the early segment probe only looks at passes on the requested job; the dry-load doc line now matches the code. Deferred, each a follow-up:
- **LOW, crew tie-in:** a pass's crew members are checked active, not tied to the job's crew.
- **LOW, note-only label:** the applied-records list shows a note-only pass as "Note-only" without its note; adding the column to its query before the migration is live would break that page, so it ships after the apply.
- **LOW, closure versus an edit waiting behind it:** a pass edit that waited for a closure's lock keeps its earlier transaction time, so the closure still counts over it.

Luna r18 (2026-12-06). Fixed: restricted-use answers must name an active prompt for the field's state (and a restricted-use product, if any), once, with a text value, and the stored key and label come from the prompt; a field whose only passes were removed shows on the proof as having no pass; a "none" leftover is refused when the tank held carried-in mix; a save retry gets its receipt even after its applicator or rig was deactivated; the save result's duplicate flag uses the reader's rule; the applied-records list no longer reads a column its query does not load. Repeats of deferrals above: late paper-pass price date, proof payer by current split, 24-hour receipt. Also deferred:
- **LOW, hard delete of a reviewed batch job:** deleting a batch job with review history can fail with a raw database error instead of a plain refusal (the delete is still refused).
- **LOW, preflight does not pin re-emitted bodies:** if staging changes a re-emitted 2.1 function before apply, this migration replaces it; the apply runbook's staging-chain proof is what catches this.
- **Not required by the contract:** answering every restricted-use prompt (the contract stores answers as entered).

Luna r19 (2026-12-06). Fixed: every office-only field action (close, end unsprayed, close remaining acres, keep/remove review, note link, clear Ready for review) re-checks the office role after its lock wait; a price snapshot is dated the day the price was read; close and its blocker check every load on the job for an unconverted stocked product, sprayed or not; close freezes prices for products that reached a pass in carried-in mix after a source-tank correction; restricted-use answers are checked after the retry lookup, so a retry survives a deactivated prompt. Repeats of deferrals above: proof payer by current split, 24-hour receipt, mix-site worklist, closure versus a waiting edit, crew tie-in, note-only label, hard-delete raw errors. Not covered by the prover: the role re-check (needs a lock race) and the carried-mix close capture.

Mason chose "Fix them first" (2026-12-06) for the four gaps Luna kept reopening; all four are fixed in this PR: a pass is priced at the catalog in force on its spray day, read from the existing `cost_history` price log (sprays from before its starting snapshot use that snapshot's price); the customer proof's payer follows the field's split in force on each pass's spray date; a new pass keeps its save key for good, so a phone retry after the shared 24-hour receipt expires returns the saved pass; and every active applicator sees every open batch job in the mixer list.

## Astra round 4 and Luna r21 on #3027 (slice 2.2, 2026-12-06)

Mason answered three business questions after these rounds (decision log `2026-12-06-pr3027-luna-cap-fix-gaps.md`): one price per product at the job's first spray day, the mixer list shows what is needed to mix, and no product may be added to a confirmed tank.

- **Fixed here:** close re-prices every product from price history at its first spray day on the job (Astra 8, 9, 12; Luna 1), proof `close_repriced`; adding to a confirmed tank is refused with `FIELD_LOAD_ADD_BLOCKED` (Astra 1-3, Taha MED 2), cases 4, 9d, 9g, 18k, S5; proof acres count each pass only for that pass's spray-day payers (Astra 7, Luna 2), proof `payer_after`/`payer_before`; close refuses a restricted-use answer for a product the pass did not spray (Astra 4); a closed job's unpassed field shows 0 acres, `unsprayed` (Astra 15); a carried product corrected to zero gets no price (Astra 14); the crew own-name rule is re-checked after the job lock (Astra 17); mark done, review, note link and remaining-acres closure keep long-lived receipts like pass save, so an expired retry replays instead of reversing a newer office decision (Astra 18), proof `done_late_retry`.
- **Mason's decision, not a defect:** the mixer list's contents for an unassigned applicator (Astra 16).
- **Refuted:** fractional historical price (Astra 11): `cost_history` tier columns are `numeric(12,2)`, so history is whole cents. Pre-history fallback (Astra 28): the first history row's old prices are the price before history began. Source-tank close check (Luna 3): a root tank's own sprayed plus leftover is in `filed` and checked; with adds blocked no top-up can follow a carry.
- **Deferred (MED, later slices or switch-on):** a late entry uses the customer's current tier, not the tier on the spray day (Astra 10, needs tier history); a late paper pass takes today's service rate (Astra 13, needs service-rate history); a pass may cite a load confirmed after its start (Luna 4, paper entries legitimately do this); closure vs. a waiting edit timestamp (Luna 5, repeat); crew member not checked against the job's crew (Luna 6, repeat); `rig_last_load` is the job's latest load, not the rig's (Luna 7, mixer screen); note-only rows show no note text and the legacy list still shows removed passes (Luna 8, 9, office screen); Astra 5, 6, 19-27, 29, 30 (waterless dry disposition, a linked but unsprayed closed job restricting a tank, takeover correction by a second mixer, named applicator removal, identical retry after a later edit, retired prompt on re-save, mixer vs. reader acres, overapplication shown as 0, review history lacks a `clear` event, recompute scope, filed-record id, preflight before locks, close vs. legacy completion lock evidence) are review-display, operations or apply-time items with no wrong stock, money or legal record while the batch switch is off.
- **Taha's delta review (2026-12-06, on 1e378f580):** MED 1 fixed earlier. MED 2 (a mid-tank add blocks close with no office exit) is closed by Mason's "Block adds after mixing": no add can be recorded, so the close blocker has nothing to catch while 2.2 is the only writer. LOWs: the preflight now checks open, non-deleted batch jobs only (fixed); the stale `20270417105000` stamp in the 2026-12-01 decision note is corrected (fixed); the add-race on `created_at` vs `confirmed_at` cannot occur with adds blocked; closure `clock_timestamp()` vs pass `now()` is deferred with Luna r21 #5 above.

## Luna r22 on #3027 (slice 2.2, 2026-12-06, head 9fa3e3713)

- **Fixed here:** the preflight also refuses an open batch job's legacy pass with more than one field row (4); the work reader lists close's restricted-use product refusal as a close blocker (6), prover case 22r; a crew can no longer newly name an archived extra field (7), case 22r; the restricted-use prompt writer re-checks the admin role after any wait on the prompt row (8).
- **Refuted:** a split-job crew naming an eligible extra outside its assignment (1, HIGH). An extra is by definition not on the job's plan, so no crew is assigned to it; Mason's 2026-11-29 "Yes, allow it" lets any crew working the job add one, the save still requires an open assignment on the job (`FIELD_WORK_SCOPE_EXPIRED`) and payer eligibility (`FIELD_EXTRA_NOT_ELIGIBLE`), and planned fields stay limited to their own crew (`FIELD_WORK_FIELD_SCOPE`, Sol r16 HIGH 1).
- **Repeats of logged deferrals:** late entry at today's tier (2, Astra 10), late paper pass at today's service rate (3, Astra 13), closure `clock_timestamp()` vs pass `now()` (5, Luna r21 #5 and Taha's 12-06 LOW).
- **Deferred (LOW):** a retry of `close_field_job` or `end_field_job_unsprayed` after its 24-hour receipt expires gets the closed-job refusal instead of the original success (9). Nothing is written twice; the office sees the job closed. Long-lived receipts for these two can follow with the office screen lane.
- **Closure vs. pass edit ordering (Luna r21 #5, Luna r22 #5, Taha's 12-06 LOW, Codex GitHub App P2 on 687e53958): fixed after #3027 merged,** by `20270418020000_field_pass_closure_race.sql`. A pass save, an office restore/keep/clear and an office note link (Taha LOW 1 on #3145) that find, under the job lock, a closure on its field stamped at or after its own start refuses once with `FIELD_PASS_CHANGED`; the retry sorts after the closure. Prover case 22s.
- **Review of #3027 after merge (2026-12-06):** the tank overdraw check is still open: Mason confirmed the 5% is measured on gallons used ("Yes, gallons used") and decided crews must not be refused for tank numbers, so it is being redesigned in its own change (session "Field tank check: log, don't block"; `decision-log.d/2026-12-06-field-tank-5pct-on-gallons-used.md`), and staging keeps the 120000 rule until then; the crew work reader and the extra-field picker list each field's state restricted-use questions (`20270418030000`, case 22t); the closure vs. pass ordering has a two-session proof (case 18r). Kept the refuse-and-retry fix from `20270418020000` rather than re-stamping the pass: the shared `update_updated_at` trigger stamps `now()`, and refusing once under the job lock gives the same order without changing that trigger. Still open (Luna r2 MED 1 on #3145, phone screen lane): the phone screen must show `rup_prompts` from the work reader and the extra-field picker; until then a first pass is saved without those answers. The batch switch is off, so no crew uses it yet.

## Field lane A (batch job save keeps its lines, #3303, 2026-12-07)

Deferred from Luna and Sol on `20270419210200_field_batch_save_keeps_lines.sql` (contract `docs/plans/2026-12-07-field-lane-a-batch-save-db-CONTRACT.md`):

- **MED, rep supplier switch falls to a catalogue cost it cannot convert:** a sales rep who switches a line to a supplier with no matching line cost gets the catalogue cost; if that cost's unit cannot be converted to the line unit it is kept as-is per line unit, and a sub-cent per-unit cost rounds to $0. Refuse or flag such a line. The fallback logic itself is unchanged from `20270413210000`.
- **MED, repeat tank after an office edit:** the repeat-tank form proposes the previous tank's rate and warehouse for a line the office has since changed (rate, warehouse) without flagging the difference; an open first-tank draft also confirms after the office changes the job's customer (allowed by Mason, 2026-12-07). Bind a mixer draft to the recipe version it was opened on, and flag rate or warehouse differences.
- **MED, top-up after a warehouse move:** a top-up can add a second warehouse under the same line id, and a later correction of that tank is refused as ambiguous (`FIELD_LOAD_CORRECTION_SOURCE_AMBIGUOUS`). Since `20270504210000` the current tablet names each saved row, so this correction saves; only a tablet opened before that change is refused, and told to reload.
- **Pre-existing, cross-rep editing:** a sales rep can edit another rep's job prices on both save paths (same role check); decide whether reps are limited to their own customers' jobs.

