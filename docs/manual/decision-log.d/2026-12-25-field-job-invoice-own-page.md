## 2026-12-25 — A billed tank-stock job's invoice is changed on its own page only

**Decision (Mason, 2026-12-25, on a card in chat):** "Block it on these". The question was whether the two older field invoice saves, for billing details and for spray details, should keep working on a billed tank-stock job's invoice.
**Why:** the job is where its spray details and lines come from, and the invoice's own page checks that the screen is up to date before it saves.
**What this forbids/implies:** `update_field_app_invoice_billing` and `update_field_app_applied_info` refuse such an invoice for every role, admins too. Its notes, date, terms, PO number and sales rep are changed on the invoice's own page. His 2026-11-21 decision (KI-03) stays for every other field invoice. Contract: `docs/plans/field-application/CONTRACT-field-billing.md`, "PR 2 as built".
