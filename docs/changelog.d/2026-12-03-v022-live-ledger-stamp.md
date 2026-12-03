## 2026-12-03 - CURRENT_STATE and KNOWN_ISSUES re-verified against live after the v0.2.2 apply

Read-only live ledger read on 2026-12-03 (America/Chicago), right after the v0.2.2 hand apply:
37 new rows, all applied 2026-12-03, latest `20261203142516`; M4 switch still off. Both manual
docs now carry that row and date in their "Last verified" stamp (the stamp stays scoped to the
live ledger). KNOWN_ISSUES: #2764's `20270319120000_order_draw_change_bumps_booking_version` is
now applied live (ledger `20261203125923`), so that entry no longer calls it staging-only. The
per-migration APPLIED LIVE records follow in their own docs PR.
