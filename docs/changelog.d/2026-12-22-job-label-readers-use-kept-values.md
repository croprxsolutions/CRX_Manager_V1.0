## 2026-12-22 — Screens and the customer proof for sprayed jobs use the label the job kept (#2952 part 2, readers step)

After a product's label is corrected, the customer proof and the screens and printouts about a job that was already
sprayed or finished now show (or check against) the REI, PHI, signal word and max label rate the job kept when it
was sprayed (PR A), not the corrected catalog. Jobs not yet sprayed, and every screen for new work, keep reading the
catalog as before.

- New migration `20270430170000_job_label_readers_use_kept_values.sql` (local candidate, not applied): the customer
  spray proof (`get_job_proof_data`) reads the kept REI, PHI and signal word. A job line's own REI/PHI still wins,
  as before.
- Screens: Chemical Application Report and field sheet, the JobDetail sheet and WPS notice, the optional safety
  sheet (which now also prints the EPA number the job kept, KI-195), the crew card in Field Crew View, a field
  invoice opened from a job, and the JobDetail max-rate badges and save check (on a sprayed job, the stricter of the
  kept max and today's catalog max). The "lines differ from the current label" notice now shows only on scheduled
  jobs (Mason, 2026-12-22). Shared helper:
  `src/lib/jobEpa.ts` (`applyKeptEpa`, `readKeptLabels`, `overlayKeptLabel`).
- Not yet: watchdog flags on old jobs still judge by the live catalog; that moves in its own follow-up (the
  function needs an idempotency key when re-emitted).

Proof: `node scripts/smoke/prove-job-label-readers-local.mjs` (local Docker, before/after) and unit tests. Not
verified: live apply. Contract: `docs/plans/2026-12-22-epa-job-label-readers-PR-B-CONTRACT.md`.
