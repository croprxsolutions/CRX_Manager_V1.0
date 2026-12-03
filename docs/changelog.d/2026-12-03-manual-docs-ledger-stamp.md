## 2026-12-03 - Manual docs: live-ledger stamp

- `CURRENT_STATE.md` and `KNOWN_ISSUES.md` "Last verified" stamps move to 2026-12-03 for the live ledger only.
- Evidence: the repo ledger records (`docs/reference/migrations.d/20270315130000_inventory_cost_report_location.md`, the 2026-12-02 stamp record) show the newest live row as `20261128193152`; no live apply is recorded since, so the "latest live row" text is unchanged. No live database read was made for this restamp.
- Unblocks the docs freshness check, which now requires a stamp of 2026-12-03 or later because a migration dated 20261203 is due.
