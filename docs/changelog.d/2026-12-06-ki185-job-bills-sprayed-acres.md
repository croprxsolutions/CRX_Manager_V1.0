## 2026-12-06 — A finished job bills and takes stock for the acres actually sprayed (KI-185, #2176)

- `20270419100000_job_bills_sprayed_acres.sql` (not applied): job completion now takes stock for what was sprayed
  (each chemical line scaled by acres sprayed / planned) and keeps the sprayed and planned figures on the spray record;
  Transfer to Invoice and the office auto-draft bill each grower's sprayed acres, sprayed quantities and per-acre fee
  from that record. A grower with 0 sprayed acres gets no invoice; a job with 0 sprayed acres everywhere is refused at
  completion; bad, unknown or repeated per-field acres are refused instead of clamped (a field the phone does not
  list keeps its planned acres, as today). A job filled from a customer's booking draws only what was sprayed, so the
  unused booked product stays on the booking (Taha's booking calculation `_sync_quote_job_reservations` re-emitted). Jobs completed before
  the migration bill their plan as before. Direct writes to `application_records` and `application_record_fields` are
  closed (only the definer functions and the service role write them).
- Proof: `node scripts/smoke/prove-job-sprayed-acres-real-schema.mjs` (JOB_SPRAYED_ACRES_PROOF_PASS).
