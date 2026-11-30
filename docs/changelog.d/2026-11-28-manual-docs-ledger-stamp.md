## 2026-11-28 - Manual docs: live-ledger stamp after release #2727

- `CURRENT_STATE.md` and `KNOWN_ISSUES.md` "Last verified" stamps move to 2026-11-28 for the live ledger only.
- Evidence: a read-only query of `supabase_migrations.schema_migrations` on 2026-11-28 shows the 103 release #2727 migrations live, versions `20261128160152` to `20261128193152`; the newest live row is `20261128193152` (`20270315130000_inventory_cost_report_location`).
- Lets the main → staging back-merge pass the docs freshness check (the 2026-11-21 lesson).
