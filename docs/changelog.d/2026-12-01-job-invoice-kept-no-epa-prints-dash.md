## 2026-12-01 — Job invoices show a dash EPA number for a product sprayed with none

A job sprayed while a product had no EPA number used to invoice that product under the number it got later, while the spray record kept its dash. Create Invoice (and a blend-ticket invoice for the job) now gives that line a dash (not a blank), and the invoice line fill no longer refills it from the catalog when the draft is edited or a line is added. Mason, 2026-12-01 ("3 dash", option B). "Not recorded" jobs and products the job kept no row for still take the catalog's number; a number typed by hand is kept; a dash reads as an unknown number to the restricted-use rule.

- Migration `20270413130000_job_invoice_kept_no_epa_prints_dash.sql` (local candidate, not applied): new private `_job_kept_no_epa`; re-emits `_transfer_job_to_invoice_intent_impl_20260908` (only the two EPA reads change, now to a dash) and `_fill_invoice_line_epa` (one early return that sets the dash). Contract: `docs/plans/2026-12-01-job-invoice-kept-no-epa-CONTRACT.md`. Decision: `docs/manual/decision-log.d/2026-12-01-job-invoice-kept-no-epa-prints-dash.md`.
- Proof: `node scripts/smoke/prove-job-invoice-kept-no-epa-real-schema.mjs` (JOB_KEPT_NO_EPA_PROOF_PASS).
- Known issue `2026-11-24-2457-job-invoice-first-epa` is fixed and its file deleted.
- Not verified: the live database (nothing applied).
