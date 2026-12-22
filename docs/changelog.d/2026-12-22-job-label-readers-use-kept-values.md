## 2026-12-22 — Screens and reports for sprayed jobs use the label the job kept (#2952 part 2, readers step)

After a product's label is corrected, everything about a job that was already sprayed or finished now shows (or is
judged by) the REI, PHI, signal word and max label rate the job kept when it was sprayed (PR A), not the corrected
catalog. Jobs not yet sprayed, and every screen for new work, keep reading the catalog as before.

- New migration `20270430170000_job_label_readers_use_kept_values.sql` (local candidate, not applied): the customer
  spray proof (`get_job_proof_data`) and the watchdog (`refresh_watchdog_flags`: rate over label on finished jobs,
  and the prior job's REI in the re-entry flag) read the kept values. A job line's own REI/PHI still wins on the
  proof, as before.
- Screens: Chemical Application Report and field sheet, the JobDetail sheet and WPS notice, the optional safety
  sheet (which now also prints the EPA number the job kept, KI-195), the crew card in Field Crew View, a field
  invoice opened from a job, the JobDetail max-rate badges and save check, and the "lines differ from the current
  label" notice (no longer offered for a product the job was already sprayed with). Shared helper:
  `src/lib/jobEpa.ts` (`applyKeptEpa`, `readKeptLabels`, `overlayKeptLabel`).

Proof: `node scripts/smoke/prove-job-label-readers-local.mjs` (local Docker, before/after) and unit tests. Not
verified: live apply. Contract: `docs/plans/2026-12-22-epa-job-label-readers-PR-B-CONTRACT.md`.
