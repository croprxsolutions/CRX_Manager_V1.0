## 2026-12-22 — A sales rep undoes credits only on their own invoices

**Decision (Mason, 2026-12-22, "Yes to your picks" to a numbered list in the coordinator chat):** "Limit reps to their own invoices when undoing credits too." Admins are unchanged.
**Why.** Undoing a credit changes what an invoice owes, just as applying one does, so it follows the 2026-12-21 rule for applying.
**What this forbids/implies:** "own" and the credit-memo half are read exactly as for applying (`2026-12-21-reps-apply-credits-own-invoices.md`): the rep is the salesperson, or there is none and they created it, on both the invoice and the credit memo. Who applied the credit does not matter. Voiding an invoice and unapplying a whole credit memo stay admin-only. Built in `20270430150000_credit_undo_own_invoices_only`; contract `docs/plans/2026-12-22-credit-undo-own-invoices-CONTRACT.md`.
