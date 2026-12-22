## 2026-12-22 — Sprayed jobs keep a copy of their label values (#2952 part 2, database step)

New migration `20270430090000_job_keeps_label_values.sql` (local candidate, not applied). A sprayed or finished
job's kept-EPA row (`job_product_epa`, KI-195) now also keeps each product's REI, PHI, the two not-applicable flags,
max label rate and unit, and signal word, copied in the same statement that keeps the EPA number, with a
`label_source` saying where the copy came from (`captured`, `cutover`, `cutover_epa_differs`). Rows that already
exist get today's product values at apply time; a product whose EPA changed since the job kept its number is
marked `cutover_epa_differs`.

Nothing anyone sees changes yet: no screen, printout or function reads the new columns. The readers (customer spray
proof, watchdog flags, field sheet, Chemical Application Report, WPS notice, crew card, field invoice checks) move
together in the follow-up readers PR; the EPA-change clearing rule follows after that.

Proof: `node scripts/smoke/prove-job-keeps-label-values-local.mjs` (local Docker, contract cases 1-10). Not verified:
live apply. Contract: `docs/plans/2026-12-22-epa-job-label-snapshot-CONTRACT.md`.
