## 2026-11-28 - Migration records: the 103 release #2727 migrations APPLIED LIVE

- The 103 records in `docs/reference/migrations.d/` for release #2727 (`20270129210000_customer_deactivation_open_work_followups` to `20270315130000_inventory_cost_report_location`) now start `APPLIED LIVE <UTC> (<Central>)` with their ledger version and name, in the README's format. The rest of each record is unchanged.
- Evidence: one read-only query of `supabase_migrations.schema_migrations` on 2026-11-28 (names stamped after `20270129190000`, the live reset excluded) returned exactly these 103 names, versions `20261128160152` to `20261128193152`, in file order.
- The reset record `20270301100000_live_test_data_reset` was already marked live and is untouched.
