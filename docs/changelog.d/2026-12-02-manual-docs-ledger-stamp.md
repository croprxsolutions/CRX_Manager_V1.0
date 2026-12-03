## 2026-12-02 - Manual docs: live-ledger stamp

- `CURRENT_STATE.md` and `KNOWN_ISSUES.md` "Last verified" stamps move to 2026-12-02 for the live ledger only.
- Evidence: a read-only `list_migrations` on the live project on 2026-12-02 returned 1348 rows; the newest live row is still `20261128193152` (`20270315130000_inventory_cost_report_location`), so the "latest live row" text is unchanged.
- Unblocks the docs freshness check, which now requires a stamp of 2026-12-02 or later because a migration dated 20261202 is due.
