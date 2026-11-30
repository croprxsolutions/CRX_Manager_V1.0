## 2026-11-30 - Manual docs: live-ledger stamp re-verified

- `CURRENT_STATE.md` and `KNOWN_ISSUES.md` "Last verified" stamps move to 2026-11-30 for the live ledger only.
- Evidence: a read-only `list_migrations` on the live project on 2026-11-30 shows 1,348 ledger rows, unchanged since release #2727; the newest live row is still `20261128193152` (`20270315130000_inventory_cost_report_location`).
- Fixes the docs freshness check that went red for every PR at midnight Chicago on 30 Nov, when staging's `20261130100000_deliveries_list_page.sql` came due.
