## 2026-11-30 — Count once restamped to 20270406150000 (#2679)

`job_ticket_stock_count_once` moves from 20270314150000 to 20270406150000, so it applies after the newest staging migration (`20270405130000_m8_office_role`) and after `20270317190000_invoiced_job_keeps_its_tickets` (#2785), whose `_job_has_live_invoice_20270317` helper its Undo Filing check now calls. Re-dated by hand, because `restamp-migration.mjs` refuses a branch holding two migrations. The SQL body is unchanged. The prover, rollback script, follow-up prover and RPC registry tests point at the new name.

Also: Undo Filing's comment (and the record) now name `20270317190000` and say the shared rule stops a ticket *leaving* an invoiced job (joining stays allowed, Mason 2026-11-30). The comment is inside the pinned body, so the `reverse_application_record` md5 pin moves to `351d31024e8e8680497f44e50e0d9d0c` in the migration and rollback script; no logic changed.
