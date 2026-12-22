## 2026-12-21 - A sales rep applies credits only on their own invoices

Mason's rule (2026-12-21): a sales rep applies a credit memo only on their own invoices; admins are unchanged. "Own" is the rule already used for changing and posting invoices: the rep is the salesperson, or there is none and the rep created it. The credit memo follows the same rule. A retried request is checked the same way, on the locked records.

The invoice page offers Apply credit to a rep only on an invoice under their own name, lists only credit memos under their own name, and shows a plain message if the server refuses.

Files: migration `20270430010200_credit_apply_own_invoices_only` (not applied), its reverse `scripts/smoke/credit-apply-own-invoices-reverse.sql`, `src/pages/InvoiceDetail.tsx`, `src/lib/myRecords.ts`, `src/lib/errorSanitizer.ts`, the proof `scripts/smoke/prove-credit-apply-own-invoices-real-schema.mjs`, and the contract `docs/plans/2026-12-21-credit-apply-own-invoices-CONTRACT.md`.
