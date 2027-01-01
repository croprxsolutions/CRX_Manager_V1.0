## 2026-12-25 — Payer lines of a tank-stock job's invoice are written only by the app's own functions

**Decision (Mason, 2026-12-25, on a card in chat):** "Block it on these".
**Why:** who pays, and how much, comes from the job. To change it, send the invoices back, fix the job and bill again.
**What this forbids/implies:** the rule is a trigger on `invoice_shares`, in every invoice status, for every role. Contract: `docs/plans/field-application/CONTRACT-field-billing.md`, "PR 2 as built".
