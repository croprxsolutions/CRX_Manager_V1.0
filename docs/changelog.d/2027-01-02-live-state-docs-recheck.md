## 2027-01-02 - Current State and Known Issues re-checked against live

Read-only reads on 2027-01-02 (14:57 UTC, 8:57 AM Central):

- Live ledger: 1,495 rows, newest `20261219164456` (`20270429140100_dec16_new_sizes_no_return_policy`). `check-migration-drift.mjs --live`
  found no row without a file and no file on `main` left unapplied. It exits 1 on two SQL differences:
  `20270301100000_live_test_data_reset` (its record says it was applied through a wrapper) and
  `20270417140000_office_calls_and_returned_unbilled` (its record explains the one-line variant). Neither is in the allowlist.
- Edge Functions: `supabase functions list`, plus every function's live files compared with `main`. `send-email`,
  `send-delivery-receipts` and `reset-user-password` are behind `main` and need a redeploy; the other six match.
- `CURRENT_STATE.md`: new stamp, releases v0.4.5 to v0.5.4, function versions, a warning that the August counts predate the
  2026-11-24 test-data reset, and the Supabase plan corrected to Pro (from To-Do 13.1, not re-read).
- `KNOWN_ISSUES.md`: new stamp (ledger only) and the release status of KI-114, KI-122, KI-187, KI-188, KI-189, KI-190, KI-191, KI-193,
  KI-210, #2061 and #2066. No entry was closed.

Not checked: live row counts and any screen. 26 of the 28 migrations applied after v0.4.0
still say "NOT APPLIED" in `docs/reference/migrations.d/`; those records were not changed here.
