# Behavior contract: no automatic application fee for a service CRX does not bill

Read at `e2ab1b13a` (branch `claude/field-2-3-app-services-a4d73a`, on staging `c754e68f1`). Revised after the Astra cold challenge (gpt-6.2-astra, high, 2026-12-04; 40 findings, disposition in §6). This change depends on 2.3 (`20270416110000_field_application_services.sql`) and ships as its own PR, stacked after 2.3.

## 1. Outcome and authority

**Business result (Mason, 2026-12-04):** billing for an outside applicator must be flexible, "charge no fee or fee, it depends." Each service carries the 2.3 switch "CRX bills the customer" (`application_services.bills_customer`).
- **On:** the automatic per-acre application fee is charged exactly as today.
- **Off:** the automatic paths add no application-fee line.

Not changed: chemical pricing (customer-supplied product included), grower all-in per-acre field prices, the fuel surcharge, and below-cost approvals for every other line.

**How the office charges a fee for an "off" service when it depends:**
- pick a billed service on that job (for example two catalog entries, "Outside, CRX bills" and "Outside, grower pays");
- bill it through Split Billing, whose service line is always added by hand and priced as today;
- or add an "Application fee" charge on a from-scratch invoice.

No new switch or screen is needed.

**Which value decides, per automatic fee:**

| Path (public entry, then private body re-emitted) | Decision |
|---|---|
| Scheduling "Transfer to Invoice": `transfer_job_to_invoice` → `_transfer_job_to_invoice_intent_impl_20260908` (newest `20270318110000`), two fee sites (single owner and per-owner group) | `v_job.application_service_bills_customer`, the job's copy of its own service. NULL (never expected after the 2.3 backfill) falls back to the service's current flag. |
| Blend ticket invoice: `create_invoice_from_blend_ticket` (newest `20270409200000`) | When the ticket has a job whose `application_service_id` equals the ticket's service, the job's copy. Otherwise the service's current flag. |
| Field-application invoice editor: `save_field_app_invoice` → `_save_field_app_invoice_impl_20260714` (newest `20270205100000`) | Same rule as blend, using the invoice's `job_id` when it has one. This editor refuses job-made and ticket-made invoices, so it is normally the service's current flag. |
| The same editor's live preview: `preview_field_app_invoice_split` → `_preview_field_app_invoice_split_impl_20260908` (newest `20270129171000`) | The same rule as the save, so the screen never shows a fee the save will not charge. |

**Not changed:**
- **Split Billing** (`_save_field_app_split_invoice_impl`): the office adds each service line by hand, which is the deliberate "charge it" choice, so it is priced as today.
- **`save_invoice`:** it only keeps lines the caller sends and is Taha's lane.
- **`create_order_from_blend_ticket`:** it adds no application fee (checked: there is no fee code in its newest body, `20261204100000`).
- **`compute_application_service_fee`:** unchanged; its only caller is the transfer, which decides before calling it.

**Smallest change:** each body is re-emitted from its newest definition with one added condition at each fee site. Each re-emit is pinned by a preflight md5 of the installed body, and signatures, owners, grants, `SECURITY DEFINER` and `search_path` are kept and checked in postflight. Nothing new: no table, column, flag or trigger.

**Authority is unchanged.**
- Wrappers keep their actor, role and idempotency checks.
- The service id comes from the job, ticket or invoice the server already reads, or for the editor from the id it sends today, which the server re-reads.
- Only admins can flip the switch, through `admin_save_application_service`.

## 2. State and failure

- **Existing rows:** no row is rewritten.
  - Every job that had a service before 2.3 has a copy of true, so transfers of existing jobs price as today.
  - A field-app editor draft re-saved after its service was turned off loses its automatic fee on that save. The preview shows this before the save. This is intended.
  - Posted, billed and job-made invoices cannot be re-saved in that editor (existing guards).
- **A fee site that adds nothing leaves no fee cost on the invoice.** An outside applicator's cost is not CRX's invoice cost.
- **No charge at all:**
  - The transfer and blend invoice still create their invoices with the chemical lines (and a $0 total when nothing else is chargeable), exactly as today with a $0 rate.
  - The split editor already refuses an empty set.
- **Timing:**
  - The job's copy is fixed when the job's service is set.
  - Catalog reads happen inside the writer's transaction (read committed), so a switch flipped while a jobless save is running may already apply to that save or only to the next one; either way the invoice matches the switch as it stood at a moment during the save, and the preview and a re-save show the current answer. Jobs are unaffected: they read their own copy.
  - Retries use each writer's existing idempotency; a replay returns the first result.
- **Rollout:** the screen flag `APPLICATION_SERVICE_BILLING_DB_READY` stays off until 2.3 and this migration are both live, so no screen can set a service off before the writers honour it. Rollback is a forward migration re-emitting the prior bodies, pinned by md5.

## 3. Delivery

A separate PR into staging, stacked after the 2.3 PR (it needs 2.3's columns), opened only after 2.3 merges. It goes through Sol at high and the Taha hold rules (no hold-list file is touched).

## 4. Proof cases (local Docker database, real migrated schema, through the public entry points as a signed-in admin or rep, with fresh idempotency keys)

1. **On (control):** each of transfer (single owner and two-owner group), blend invoice, editor save and preview charges the fee at the customer's season rate on ordinary acres. Exact cents per payer are asserted, the fee line is identified by `is_application_fee` and the service name (not the fuel line), and the expected rate is positive.
2. **Job copy off, service now on:**
   - transfer and blend charge no fee;
   - chemicals are unchanged, with the same lines and cents as the control;
   - the total equals the control total minus the fee.
3. **Job copy on, service now off:** transfer and blend still charge the fee (the copy wins).
4. **Jobless:** with the service off, the editor save and the preview both show no fee; with the service on, both show the fee.
5. **Ticket's service differs from the job's:** the ticket's service's current flag decides, in both directions.
6. **Split Billing:** a hand-added service line on an off service still prices at the customer's rate (unchanged).
7. **Fail-before:** cases 2–5 charge the fee before the migration and not after; cases 1, 3 and 6 are identical before and after.
8. **Postflight:** signatures, owners, EXECUTE grants, `SECURITY DEFINER` and `search_path` match the predecessors, and each new body equals the old body plus only the added lines (a normalized diff in the proof).

## 5. Open business decisions

None block the build. One item is reported to Mason as a follow-up question, not decided here: the fuel surcharge, when that setting is on, is still computed on acres for an "off" service.

## 6. Astra challenge disposition (2026-12-04)

- **Adopted:**
  - #1: the transfer path was missing; added.
  - #4/#7/#25–28/#33: dropped the split typed-rate refusal, so split is unchanged.
  - #12/#14: moot now that split is unchanged.
  - #13: NULL handling made explicit.
  - #15/#35: proof fixtures come from real job and service actions, both disagreement directions, and positive rates.
  - #23: the fee is identified separately from fuel.
  - #36: exact cents per payer.
  - #39: postflight checks grants, owners and definer settings, not just hashes.
  - Preview: added, so the screen matches the save.
- **Refuted:**
  - #2: the blend → order route adds no fee.
  - #9: the field-app editor refuses job-made invoices, so pricing never waits on a later job link.
  - #19/#20/#21: chemical and customer-supplied pricing are untouched by this change; any defect there predates it and would be its own item.
- **Answered by §1:**
  - #5/#6: an "off" switch means CRX does not bill the application; the per-job "it depends" choice is the service picked, Split Billing, or a charge line.
  - #3: `save_invoice` computes nothing.
- **Accepted by design:**
  - #8/#22/#24/#29/#30/#32: existing behaviour, unchanged by this change.
  - #11/#16/#17/#18: the job's copy is the stable record; catalog-time reads apply only to jobless or mismatched lines.
  - #31: authority is unchanged.
  - #34: no new below-cost path; an omitted fee requests no approval.
  - #37: totals flow through the existing invoice and share code.
  - #38: the report's "billed by CRX" is the job's billing default, as documented in 2.3.
  - #40: rollout is behind the screen flag.

## Settled for Luna

- Split Billing is intentionally unchanged: a hand-added service line is the office's deliberate charge.
- The fuel surcharge is intentionally unchanged (an open business follow-up).
- `create_order_from_blend_ticket`, `save_invoice` and `compute_application_service_fee` are intentionally unchanged (no automatic fee, or decided by the caller).
- The service screen already has the "CRX bills" switch and outside-company picker (`src/components/application-services/ApplicationServiceBillingFields.tsx`, wired in `ApplicationServiceDetail.tsx`), hidden by `APPLICATION_SERVICE_BILLING_DB_READY = false` until 2.3 and this migration are live (§2 Rollout). Not a missing screen.
- Luna r2 LOW: `docs/app-workflow-map.html` keeps its date when its generated content is unchanged (`npm run generate-map` reports "unchanged (date kept)"); not stale.

## Status: PARKED (Mason, 2026-12-04: "Yes, park it")

Parked until after 2026-12-15, then goes through Taha's review: the change re-emits invoice writers in Taha's lane (`transfer_job_to_invoice` path, chemical/blend invoices). No further rounds, fixes or PR until then.

- Early advisory Sol (`gpt-6.2-sol` high via `luna-review.mjs --sol`, head `176c54f69` vs `origin/staging` `64bc6e159`): FINDINGS 24 (1 BLOCKER, 2 HIGH, 11 MED, 10 LOW). Fee-branch items still open when work resumes: the Settled-for-Luna wording (BLOCKER), one billing-flag read per save instead of per payer (HIGH), preview vs save job lookup for a new payer, zero-line drafts, fuel surcharge on the reduced subtotal, rollback leaving off-flags in place, missing grant check in the postflight, proof checking amounts but not fee rows or costs, contract case-wording and changelog wording. The 2.3 findings in that run were fixed on the 2.3 branch (`8d5f7fe5f`).
- Open Mason question for the later work: should the fuel surcharge still apply when CRX does not bill the service?
- When resumed: merge staging (with 2.3), restamp, regenerate the md5 pins and the migrations.d sha, re-prove, Luna, then gate Sol.
