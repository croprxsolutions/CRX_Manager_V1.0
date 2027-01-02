## 2026-12-22 - A sales rep undoes credits only on their own invoices

Mason's rule (2026-12-22): the own-invoices rule for applying credits (2026-12-21) covers undoing them too. A sales rep takes back an applied credit only when the invoice and the credit memo are under their own name; admins are unchanged. A retried request is checked the same way, on the locked records. No page changes: no screen undoes a single applied credit.

Files: migration `20270430150000_credit_undo_own_invoices_only` (not applied), its reverse `scripts/smoke/credit-undo-own-invoices-reverse.sql`, the proof `scripts/smoke/prove-credit-undo-own-invoices-real-schema.mjs`, and the contract `docs/plans/2026-12-22-credit-undo-own-invoices-CONTRACT.md`.
