# Retired application service keeps its fee on jobs that already use it (#2908) — behavior contract

Read at `origin/staging` c60be5ae9 (2026-12-03). Read again and re-checked on `origin/Dev` 1826c95334 (2027-01-01):

- The helper body is still the one from `20260728182141`; its only caller is still the job transfer, now `20270420150100_job_bills_sprayed_acres.sql`, which bills the sprayed acres.
- Tank-stock jobs do not use this helper: they keep the rate stored at the first spray and already bill a switched-off service.
- **Order:** without the office service screens (#3230), the job page shows "No service fee" for a switched-off service, while the invoice would now charge it. Those screens name such a service "(not in the active list)". Without this change's own job page, new jobs still pick up a switched-off default. So this lands in `Dev` after #3230, and is applied live only after the app version with both is live.
- **New work:** a customer's default service that was switched off is no longer filled in on a new job (`JobDetail.tsx`). Otherwise that hidden service would reach new jobs and now be billed. No other screen or database function copies that default.

## Outcome and authority

- **Business result (Mason, 2026-12-03, "Still charge it"):** a job that already uses an application service is billed that service's per-acre fee when it is transferred to an invoice, even if an admin retired (deactivated) the service after the job was made. A retired service is only hidden for new work.
- **Jobs made after the switch-off (Mason, 2027-01-01, "Yes, charge them"):** a job made while its customer's default service was already switched off is billed the fee as well. Asked because the old job page showed "No service fee" on such a job while the service was saved with it, and no stored fact separates these jobs from the others. Before the live apply, the office looks over the jobs not yet invoiced whose service is switched off. This PR stops new ones: a switched-off default is not filled in on a new job.
- **Acceptance rule (from Astra S29):** for an otherwise identical job with the same saved service, retiring that service alone produces exactly the same invoice as leaving it active: same lines, acres, rate, extended cents, cost, header, payer shares, commissions and audit rows. Every existing transfer pricing rule (transfer-time default/override lookup, per-owner rounding, the price-override skip on the single-owner path, cost booking) is kept unchanged and applies to retired services exactly as to active ones. This PR changes no pricing rule.
- **Smallest change:** one new migration re-emitting `public.compute_application_service_fee(uuid, uuid, numeric, integer)` with only `OR NOT v_service.is_active` removed from line 79. A non-null unknown service id with positive acres still returns its exact existing packet (all zeros, `source='inactive'`, `service_name` NULL); a null id or non-positive acres still returns `source='none'`. Everything else in the body, the office-only gate, `SECURITY DEFINER`, `search_path`, and the revoked grants stay byte-identical. Files: the migration, its reverse script, a real-schema prover, a changelog record, a migrations.d record. No screen change, no new table/flag/lock.
- **Who may act:** unchanged. The helper has no direct grant (revoked from PUBLIC/anon/authenticated in `20260728182141`); it is only called inside the transfer RPC, which admits only active `admin` and `sales_rep` profiles and refuses `office` (`20260914100800_bind_transfer_invoice_intent.sql:483`). No permission changes in this PR; existing permissions are kept exactly.
- **Another rep's job:** who may create an invoice from a job, and whose name it carries, is decided already and does not change here. Mason, 2026-10-13: sales reps work with any customer and invoice under their own name; "Never propose admin-only or own-customer-only invoicing again" (`DECISION_LOG.md`). Mason, 2026-10-14: a rep's invoice carries the rep's own name, "and reps still invoice any customer". Mason, 2026-12-25: "Any rep, but warn them" may change a spray job that is another rep's; never turn that warning into a permission without a new decision (`decision-log.d/2026-12-25-other-rep-spray-job-warning.md`). So a rep who invoices another rep's completed job bills the same lines its own rep would, this fee included, exactly as with an active service today.
- **Server-derived values:** the service, rate (customer season override else service default), cost, and acres all come from the job and its shares on the server; nothing new is taken from the screen.

## Facts

- Newest helper body: `supabase/migrations/20260728182141_secdef_pricing_reads_office_only.sql:42-125`. Lines 79-88 return all-zero with `source='inactive'` when the service is inactive.
- Only remaining caller: `_transfer_job_to_invoice_intent_impl_20260908`, newest in `20270420150100_job_bills_sprayed_acres.sql` (multi-owner per-member loop `:1309`; single-owner per-share loop `:1630`, which skips shares carrying `price_per_acre_cents`). Both skip the fee line when the fee is 0. `git grep` of migrations from 2026-10 on finds no other caller; `save_job`'s newest impl chain does not call it.
- Open PR #2842 re-emits the transfer impl but not the helper; no open PR re-emits the helper. Local group A (`field-invoice-db-fixes`) changes `save_application_service`, not the helper.
- The new-work picker (`src/components/field-app/ApplicationServicePicker.tsx:39-40`) lists only active services.
- P4 answered (Sol trace): direct `save_job` accepts an inactive service id on a new job (`20260904185900…:1136`); the picker hides it. Unchanged here; noted as a follow-up.
- P5 answered (Sol trace): an admin can edit/save (`save_invoice`), post (`post_invoice` / `post_invoice_group`) and print a transferred unposted invoice, single or group member, with no inactive-service check (`src/pages/InvoiceDetail.tsx:1311,1398,1830`). Only the separate per-acre and split-billing saves refuse an inactive service.

## State and failure

- **Automatic record changes:** none new. Transfer already creates the fee line; this only stops a retired service from zeroing it.
- **Rules that always hold:** fee = round(rate × acres) in whole cents, unchanged math; per-share skip for growers on an all-inclusive price override unchanged.
- **Existing rows:** no stored data changes. Jobs already transferred keep their invoices as they are. A job transferred after this lands, or voided and re-transferred, bills the fee at the retired service's stored rate/override. Rollout: DB-only; the deployed app never calls the helper, so old and new app both work.
- **Timing:** retry/double-click/idempotent replay behavior is the transfer RPC's and is unchanged. An admin retiring a service mid-transfer: the helper reads the service row in the transfer's transaction; either value now gives the same fee.
- **Undo:** void/unpost unchanged.

## Delivery

One migration PR into `Dev`, no screen PR. Sol-list (database + money). No live apply here.

## Proof cases (real migrated DB in the undo-paths Docker prover, test data only)

- P1. Matched fixtures: two otherwise identical completed single-owner jobs on the same service; retire the service through the real admin save RPC (`admin_save_application_service`, `20260729035923_application_service_atomic_save.sql:87`), read back that default, override and job reference are unchanged; transfer one job with the service active (before retiring) and one after, through the public transfer RPC as admin. Then the two invoices match field-for-field (fee line count, acres, rate, extended cents, cost_cents, header total/cost, shares). Fractional acres so rounding is exercised. Fail-first: before the migration the retired job's invoice has no fee line.
- P2. Same matched comparison on a multi-owner (split) job, one owner with a season customer override (including one legitimate zero override that must stay zero) and one on the default.
- P3. Transfer as an active sales rep also bills the retired fee; a driver, an `office` user, an inactive rep and a signed-out caller are refused at the transfer entry point with no invoice, item or audit rows written; `authenticated` still has no EXECUTE on the helper.
- P4. Record (fact only) whether `save_job` accepts a NEW assignment of an inactive service id.
- P5. Trace (fact, then decide): can an office/admin user still edit/save, post and print the unposted invoice that transfer created with a retired service? If the field-app invoice save refuses it, report; that path is owned by group A's `save_field_app_invoice` change and is handled there or as a follow-up, not silently here.
- P6. forward → reverse → forward on a fresh eligible job each time (fresh idempotency key, so replay is not measured); invoices created in each interval keep what they were issued with. The reverse script pins the exact forward body hash before restoring.
- P7. A job made after the switch-off gets the same invoice as the matched job billed while the service was active (Mason, 2027-01-01).
- Idempotent retry of a transfer that completed before rollout returns its cached (fee-free) result: that is correct replay behavior, not a defect (Astra F23).

## Astra challenge (2026-12-03, 29 findings) — dispositions

- F1, F2, F3, F6, F7, F8, F9, F19, F20, F21, F22: existing active-service pricing/booking behavior; settled by the acceptance rule (retired == active) and proved by matched fixtures in P1/P2. Not changed or decided here.
- F4: transfer-time pricing is the existing rule for active services; Mason's "Still charge it" = same as active. No new decision.
- F5 → P1 retires via the real admin RPC. F16/F17 → P3. F18 → exact NOT FOUND packet stated. F23 refuted (correct replay). F24/F25/F26 → P6; cutover is invoice creation by transfer. F27 → body-hash pins + Sol re-verifies the caller inventory on the candidate.
- F10/F11/F12/F13: new-assignment enforcement and picker display are "hidden for new work" UI behavior, unchanged here; P4 records the server fact; picker display of a retired selection DID show "No service fee" (Opus MED-1); the separate office service screens (#3230) fix that, see Order above; other retired services stay hidden.
- F14 → P5 trace. F15: blend-ticket route difference stays a named follow-up (Taha's lane until 12-15).

## Out of scope (follow-ups, not decisions for this PR)

- A job page that was open before an admin switched the service off can still fill it in or offer it on a new job. The page reads the services once, when it opens, for the picker as well. The job then bills the service it shows, which is the rule above. The other way round, a default switched on again after the page opened is not filled in: the page shows "No service fee" before the save, the picker does not list the service either until the page is reloaded, and nothing on a saved job or invoice changes.
- Blend-ticket invoices also drop the fee for an inactive service (`20270409200000_blend_invoice_below_cost_lines_approvable.sql:404-407`) — chemical billing, Taha's lane until 12-15. Closed by `2027-01-02-blend-ticket-fee-and-rate-unit-CONTRACT.md`.
- Field-application invoice saves refuse loudly with "Application service not found or inactive" (`20270224130000…:306-311`): not silent, so not this bug.

## Open business decisions

None. Settled by Mason 2026-12-03 and 2027-01-01.
