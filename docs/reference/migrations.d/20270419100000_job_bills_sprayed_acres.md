**LOCAL CANDIDATE — NOT APPLIED.** `20270419100000_job_bills_sprayed_acres.sql` (LF-normalized SQL sha256: `fa0599ab4757e251d7868da36a0e7fb102e07b0249d31ad4fb6c8f614ec4ab0e`). KI-185 (#2176, HIGH; decision 33 and
Mason's 2026-11-22 answers 1-4). Contract: `docs/plans/2026-11-22-job-bills-sprayed-acres-CONTRACT.md`. Adds
`application_records.sprayed_revision` and `planned_acres`; seven private helpers (`_job_sprayed_qty_20270418`, `_job_field_sprayed_20270418`,
`_job_sprayed_record_20270418`, `_job_sprayed_total_20270418`, `_job_line_sprayed_qty_20270418`,
`_job_sprayed_shares_20270418`, `_job_sprayed_check_20270418`; owner postgres, no API grant); re-emits
`_complete_job_replay_impl_20261015` (preflight pins md5 `0fc4e07bd31e23a56c37ca7bf8c9301b`, the 20270410150000 body;
postflight pins `2dbd8f4d0c1433cc4444b67b58d8094b`) and `_transfer_job_to_invoice_intent_impl_20260908` (preflight pins
`4a5bbfc89bd4a5324dbbf0aab9394a9d`, the 20270416213000 body; postflight pins `2143a1c64bb1d604114510640219d4a3`), owners,
SECURITY DEFINER, `search_path` and ACLs unchanged (checked in postflight). Closes direct writes on `application_records`
and `application_record_fields` (table and column INSERT/UPDATE/DELETE revoked from PUBLIC, anon, authenticated; policies
`arf_insert`, `arf_update`, `arf_delete` dropped; postflight checks). No row changes. Takes `LOCK TABLE jobs IN EXCLUSIVE
MODE`: apply outside office hours. Apply after 20270410150000, 20270413210000 and 20270416213000. Proof:
`node scripts/smoke/prove-job-sprayed-acres-real-schema.mjs` (JOB_SPRAYED_ACRES_PROOF_PASS). Rollback: a reviewed
migration re-emitting the two pinned bodies and dropping the helpers, only while no completed, unbilled job has a record
with `sprayed_revision` (its stock was taken for the sprayed quantity).
