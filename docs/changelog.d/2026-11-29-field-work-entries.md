## 2026-11-29 - Field 2.2: work entries, Ready for review, and office close for batch field jobs

Adds the database foundation for slice 2.2: pass-based batch work entries, load segments, versioned review history, extra-field notes, acre closures, “Ready for review” marker, legal records on office close, and batch-only safety guards. Stored job statuses remain unchanged. Production batch creation stays disabled until the documented review, billing, and corrections dependencies are live.

Migration: `20270417120000_field_work_entries.sql` (local candidate). The requested `20270316170000` stamp was too early for the checked-in sequence. `origin/staging` uses `20270409200000` for `blend_invoice_below_cost_lines_approvable.sql` and later added `20270410100000_order_edit_keeps_booked_cost.sql`; this migration was restamped to `20270417120000` so it follows the current staging chain.

Luna round 1 fixes (2026-11-30) keep the final stamp and correct the candidate against the v3 contract: non-office pass saves are limited to the caller's applicator identity; finite numeric and non-NULL version checks are enforced; office field links use the shared pass-date payer resolver; close preserves crew snapshots and the closed reader returns crew and weather; dry-load rates use the input-rate fallback; and the work reader identifies zero-acre jobs that must use Ended unsprayed. D5c is unchanged: stored status is `in_progress` until office close, with `field_work_done_at` marking Ready for review.

Luna round 2 fixes (2026-11-30): pass weather numbers use the same finite-number check as acres; a gauge result without a leftover disposition is refused; editing a pass without sending its load segments is refused instead of dropping the load link; an office link on a split field naming no job payer stores that split payer instead of nothing.

Luna round 10 fix (2026-12-03): `get_field_job_work` now returns each pass's start and end weather, tach readings and crew member ids in the shape `save_field_work_pass` takes, so an edit can send them back instead of erasing them (the save replaces all of them). Proof case 9.

Codex GitHub App fixes (2026-12-03): the closed-job legal record prints each product's actual rate in the recipe's rate unit (or per acre of the load unit when the units cannot convert), and its weather keeps the flat keys the existing logbook export and field dashboard read, beside the start and end readings; its EPA numbers use the job's kept number, so a catalog change before close does not reach it.

Sol round 7 fixes (2026-12-03): the closed-job legal record keeps each pass's carrier rate as it was when sprayed, includes chemical carried over from the previous tank, leaves out a product corrected to zero, and stores the applicator name and license like the existing writer.

Sol round 7 finding 1 (Mason, 2026-12-03): only an admin, the job's creator or whoever entered a work pass can remove it in review; any office user can still keep it or undo a removal.

Codex App fix (2026-12-03): a job cannot close while a pass that sprayed carried-over mix has no carrier rate; set the job rate and re-save the pass, so the legal record never leaves that chemical out.

Codex App fix (2026-12-03): a job cannot close while any product on a pass has no rate; the legal record is never filed with a blank dose.

Codex App fix (2026-12-03): a job cannot close while carried-over mix holds a product whose units could not be converted; correct that load first, so the legal record never leaves it out.

Astra review fix (2026-12-04): a late pass or a restored pass cannot spray more from a tank than it held once a closed job used that tank; a pass from a load must name the load's rig; one chemical files as one line even when entered in different units; a removed pass must be restored before it is linked to a field; clearing "Job done" no longer marks an untouched job started.

Astra round 2 fix (2026-12-04): a pass with no carrier rate cannot be saved on a tank a closed job already used; a job cannot close while a load it sprayed holds a product with no stock-unit conversion, so the hold is never released without stock leaving the warehouse count.

Astra round 2 follow-up fixes (2026-12-05): a load input must be a tank total, not a per-acre rate; a gauge is recorded only on a load the pass's rig carried; changing a pass's applicator, rig or loads clears the office's kept mark; filed spray records carry the gallons sprayed and one consistent set of weather readings with their sources; a closed job shows no close warnings; a remaining-acres closure cannot exceed the unsprayed planned acres; a service added after the first spray still gets its rate frozen; a job ended unsprayed no longer blocks passes on the tank it took carry-over from.

Sol round 15 fix (2026-12-05): a pass records the gallons per acre it was sprayed at (defaulting to the job's), so a paper pass entered after a rate change files the right dose; adding chemical to a tank is refused once a closed job used its carry-over.

Sol round 16 fix (2026-12-05): a crew sent to one field of a split job can record work only on its own field and only while that assignment is open, and can mark the whole job ready only when every field was theirs; a late copy of a pass the office already kept stays flagged as a possible duplicate, and the job cannot close until the office keeps or removes it.

Astra round 3 and Taha review fixes (2026-12-05): close accepts up to 5% calibration drift on a tank; a top-up before any spraying no longer blocks close; a customer-supplied product needs no stock unit; the office can record a pass under an applicator, rig or crew member deactivated since; the mixer's acres left is counted field by field; a reviewed same-day pair no longer blocks close; extra-field eligibility honors job-specific shares; a source tank can be corrected when no closed job filed a dose from it; a field taken off the plan keeps its reported acres closable.
- Luna r17 fixes: a same-day pass stays flagged until the office decides that pass; Ended unsprayed refuses an unconverted stocked product; preflight refuses pre-2.2 sprayed batch passes; correction retries return their saved result; unrelated price tiers no longer block capture; unsprayed proofs show zero acres; closures stamp after lock waits; the combined gauge save honors the shared-load invoice guard.
- Luna r18 fixes: restricted-use answers are checked against the state's active prompts and stored with the prompt's own key and label; removed-only fields read as unsprayed on the proof; a 'none' leftover with carried-in mix is refused; save retries survive a deactivated applicator or rig.
- Luna r19 fixes: office actions re-check the office role after lock waits; price snapshots are dated the day the price was read; close checks every load for unconverted stock; close freezes carried-mix prices; RUP answers are validated after the retry lookup.
- Mason's "Fix them first" (2026-12-06): each pass is priced at the catalog in force on its spray day, read from the existing `cost_history` price log; new `field_work_pass_receipts` keeps a new pass's save key permanently; the customer proof's payer follows the split in force on the spray date; every active applicator sees the mixer job list.
- Mason's "One price: first spray day", "What's needed to mix" and "Block adds after mixing" (2026-12-06, after Astra round 4): close re-prices every product from `cost_history` at its first spray day on the job; `add_to_field_load` on a batch tank now refuses with `FIELD_LOAD_ADD_BLOCKED` (mix a new tank; corrections still work); the batch proof counts each pass's acres only for the payers in force on its spray day; close refuses a restricted-use answer naming a product the pass did not spray (`FIELD_JOB_CLOSE_RUP_PRODUCT`); `field_work_pass_receipts` gains `operation` and also keeps mark done, review, note link and remaining-acres closure receipts.
