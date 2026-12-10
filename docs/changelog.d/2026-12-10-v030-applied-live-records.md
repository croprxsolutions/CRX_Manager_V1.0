## 2026-12-10 - v0.3.0 migration records APPLIED LIVE; live-state stamps; language-safe rollback fingerprints

Release v0.3.0 (#3314) merged to `main` as `49a2e5f1f` (tag `v0.3.0`). Its 49 migrations were applied
live on 2026-12-10 between 04:54 and 05:26 UTC (evening of 2026-12-09 Central), ledger `20261210045436`
to `20261210052620`. Read-back after the last row: 49 ledger rows, names equal the 49 release files in
stamp order, M4 billing switch still OFF. Per-batch notes are the "Applied live" comments on #3314.

- The 49 records in `docs/reference/migrations.d/` now open with APPLIED LIVE, the UTC and Central time
  and the ledger version. Rows 37-40 ran in one batch ending at `20261210052217` (row 41); their own
  versions were not copied into the apply notes, so those four records give the batch and its bound.
- Row 23 (`20270417140000_office_calls_and_returned_unbilled`) ran with one line changed in its
  fingerprint helper, because plpgsql's language OID is 13619 on staging and 13573 on live. Its record
  gives the line, both sha256 values (file `629a8bc6…`, ledger `c6045c0b…`) and Taha's approval.
- `CURRENT_STATE.md` and `KNOWN_ISSUES.md` "Last verified" move to 2026-12-10 for the live ledger only
  (latest live row `20261210052620`). CURRENT_STATE records the release and the `process-blend-ticket`
  deploy v31 → v32 (returns `410 BLEND_TICKET_OCR_DISABLED`). KNOWN_ISSUES: KI-185's
  `20270420150100_job_bills_sprayed_acres` and the `customer_addresses` narrowing
  (`20270417180000_crew_customer_addresses`) are now live.
- Root cause for later files: the two rollback scripts that carry this helper
  (`scripts/smoke/office-calls-and-returned-unbilled-reverse.sql`,
  `scripts/smoke/office-reads-invoice-post-version-reverse.sql`) hash plpgsql as `13619|13619` in every
  database, so they run on live with their reviewed pins; `docs/reference/gotchas.md` says to hash
  `pg_language.lanname`, never an OID. Applied migration files are unchanged.
