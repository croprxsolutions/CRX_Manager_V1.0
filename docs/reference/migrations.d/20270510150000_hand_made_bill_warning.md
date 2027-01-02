**LOCAL CANDIDATE — NOT APPLIED.** `20270510150000_hand_made_bill_warning.sql` (canonical LF SQL sha256: `3dbff91c141461ab846b9bdd63a754dde506fd1238f971f5d671ebdb46c6484d`). Two new read-only functions and one private helper; no row, table, policy, trigger, existing function or grant changes.

**Functions** (all STABLE, SECURITY DEFINER, `search_path = public, pg_temp`, owner `postgres`)

- `get_hand_made_bills_for_job(p_job_id uuid)` → jsonb array `{invoice_id, invoice_number, invoice_date, status}`: live field invoices typed by hand (no job, no blend ticket, at least one line) that look like this job's work. Every value is null when the caller may not open the invoice.
- `get_jobs_like_hand_made_invoice(p_field_ids uuid[], p_product_ids uuid[], p_invoice_date date)` → jsonb array `{job_id, job_number, job_date, status, billed}`: jobs that look like a field invoice being typed, saved or not. `billed`: a live invoice of the job or of its blend ticket. No date means today, Central time. At most 500 fields and 500 products.
- Both: an active admin or sales rep with Job Schedule or Field Invoices not switched off; EXECUTE for authenticated only. Advice only: nothing calls them to refuse a save.
- `_jobs_like_field_bill(p_field_ids, p_product_ids, p_invoice_date, p_job_id)`, private, no grant: the one matching rule (shared field; dated from 14 days before the work to 60 days after, 180 with a shared product the job bills).

**Order: after `20270506200000`.** The screens that call it ship after it. Contract: `docs/plans/2027-01-02-hand-made-field-invoice-warning-CONTRACT.md`. Proof: `node scripts/smoke/prove-hand-made-bill-warning-real-schema.mjs` (Docker, network off; `HAND_MADE_BILL_PROOF_PASS`). After an apply: `npm run smoke:live -- --spec hand_made_bill_warning` (read-only). Rollback: `scripts/smoke/hand-made-bill-warning-reverse.sql` as its own reviewed migration, after the screens are reverted.
