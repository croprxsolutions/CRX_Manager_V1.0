## 2026-11-29 - Refresh the live ledger verification for Load-Out staging readiness

- `CURRENT_STATE.md` and `KNOWN_ISSUES.md` were rechecked for the live migration ledger only.
- Supabase's read-only migration listing at 2026-11-29 14:52 UTC returned 1,348 rows. The newest live row remained `20261128193152` (`20270315130000_inventory_cost_report_location`). The ledger did not include the parked `20270316140000_load_out_snapshot` migration.
