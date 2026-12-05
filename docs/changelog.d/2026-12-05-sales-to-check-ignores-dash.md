## 2026-12-05 — Sales to check no longer lists a job invoice's dash line as "not reviewed"

Since the job-invoice dash (PR #2842), a posted line for a product sprayed with no EPA number stayed in Sales to check as "Restricted use not reviewed", and nothing could clear it (#3033). The queue now treats a saved "—" as no number. A real number still not reviewed (including one the product got before the invoice was made), any restricted-use reason and brand reasons are still listed. No stored data or money changes.

- Migration `20270417110000_sales_to_check_ignores_dash.sql` (local candidate, not applied): re-emits `get_epa_sales_to_check` with that one condition changed.
- Proof: `node scripts/smoke/prove-job-invoice-kept-no-epa-real-schema.mjs` (SALES_TO_CHECK_DASH_PROOF_PASS: six posted cases read through the queue before and after).
- Not verified: the live database (nothing applied).
