**LOCAL CANDIDATE — NOT APPLIED.** `20270419100000_job_bills_sprayed_acres.sql` (LF-normalized SQL sha256: `dba0e8ed7bb1659289a2f05396afe8a2dba2e237c01dd86d17ade422c6ade91d`). KI-185 (#2176, HIGH; decision 33 and
Mason's 2026-11-22 answers 1-4). Contract: `docs/plans/2026-11-22-job-bills-sprayed-acres-CONTRACT.md`. Adds
`application_records.sprayed_revision` and `planned_acres`; seven private helpers (`_job_sprayed_qty_20270418`, `_job_field_sprayed_20270418`,
`_job_sprayed_record_20270418`, `_job_sprayed_total_20270418`, `_job_line_sprayed_qty_20270418`,
`_job_sprayed_shares_20270418`, `_job_sprayed_check_20270418`; owner postgres, no API grant); re-emits
`_complete_job_replay_impl_20261015` (preflight pins md5 `0fc4e07bd31e23a56c37ca7bf8c9301b`, the 20270410150000 body;
postflight pins `a9b514a3235852ec33fb2f38760e4816`) and `_transfer_job_to_invoice_intent_impl_20260908` (preflight pins
`4a5bbfc89bd4a5324dbbf0aab9394a9d`, the 20270416213000 body; postflight pins `78403bad3aa870792c67096f18b61984`) and Taha's
booking calculation `_sync_quote_job_reservations` (preflight pins `dceb55c5ff8556ac974a97a7e85d11b1`, the 20270309090000 body;
postflight pins `0fbb6908970bde486a3256406ab09376`: a completed job's demand is its sprayed quantity, so a booking-backed job
sprayed 80 of 100 draws 80 and the 20 stay booked; completion re-syncs the booking after the record keeps them), owners,
SECURITY DEFINER, `search_path` and ACLs unchanged (checked in postflight). Closes direct writes on `application_records`
and `application_record_fields` (table and column INSERT/UPDATE/DELETE revoked from PUBLIC, anon, authenticated; policies
`arf_insert`, `arf_update`, `arf_delete` dropped; postflight checks). No row changes. Takes `LOCK TABLE jobs IN EXCLUSIVE
MODE`: apply outside office hours. Apply after 20270410150000, 20270413210000 and 20270416213000. Proof:
`node scripts/smoke/prove-job-sprayed-acres-real-schema.mjs` (JOB_SPRAYED_ACRES_PROOF_PASS). Rollback: a reviewed
migration re-emitting only the completion body from 20270410150000. Keep this transfer body and its helpers while any
record has `sprayed_revision` (its stock was taken for the sprayed quantity, and a void makes it billable again); re-emit
the old transfer body only when no record has it.
