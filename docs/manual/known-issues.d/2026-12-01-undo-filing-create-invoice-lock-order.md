## 2026-12-01 — Undo Filing and Create Invoice on the same blend ticket can deadlock

**Severity:** LOW. **Area:** blend tickets, job stock, field billing. **Status:** ACCEPTED.
**Owner:** Mason. **Tracked:** #2679 (Taha's LOW 2 at `c5f1f8dc4`, kept as an accepted limit).

Undo Filing on a blend ticket (`reverse_application_record`, from
`20270410150000_job_ticket_stock_count_once.sql`) locks the ticket's job row first, then the
ticket row. Create Invoice on a blend ticket (`create_invoice_from_blend_ticket`) locks the
ticket row first, then the job row. If two people press those two buttons on the same ticket at
the same moment, Postgres cancels one of them with "deadlock detected". The same is accepted for
Undo against job delivery completion.

What it affects: one person sees an error and has to press the button again. Nothing is left
half-saved, because each action runs in one database transaction and the cancelled one rolls back
in full. No stock, invoice or money is lost.

Why it stays: Undo takes the job row first on purpose, so it waits behind job completion and job
invoicing on that row (the record-number lock and the "job already invoiced" check depend on that
order). Taking the ticket first would reopen the gap the job lock closes. If the Undo Filing
redesign touches this code again, keep one shared lock order for every path that locks both rows.
