## 2026-11-30 — Count once restamped to 20270405130000 (#2679)

`job_ticket_stock_count_once` moves from 20270314150000 to 20270405130000, so it applies after `20270317190000_invoiced_job_keeps_its_tickets` (#2785), whose `_job_has_live_invoice_20270317` helper its Undo Filing check now calls. Re-dated by hand, because `restamp-migration.mjs` refuses a branch holding two migrations. The SQL body is unchanged. The prover, rollback script, follow-up prover and RPC registry tests point at the new name.
