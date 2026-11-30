## 2026-11-30 — Customer Transactions shows returned checks

`supabase/migrations/20270323120000_transaction_review_returned_checks.sql` adds a "Returned Check" row to Customer Transaction Review for every bounced check recorded through M9, putting back what the check had paid on invoices, so the running balance matches A/R, the invoice and the customer statement. Record: `docs/reference/migrations.d/20270323120000_transaction_review_returned_checks.md`. Proof: the real-schema prover on a local migrated database. Not applied to staging or live by this change.
