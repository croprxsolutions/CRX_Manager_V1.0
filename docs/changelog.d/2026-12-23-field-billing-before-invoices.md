## 2026-12-23 - Field job billing: the database items to finish before invoices are made

New migration `20270502230000_field_billing_before_invoices.sql` (not applied anywhere live), issue #4654. It creates no invoice, and every job's preview gives the same answer as before.

- **Who pays on a job** (the split saved on the job) is written only when the job is saved. Direct table writes are closed; no screen used them.
- **The ready list** now says "nothing to bill" when a job's whole total is $0, and names a line too large to be real, as the preview already did.
- **"Use the job's split"** is refused on a field where it already matches Field Setup, because it would change nothing today and could hold the old payers later. A split already picked stays and can be put back to automatic.
- **"Usage changed"** also shows when a correction only confirms a $0 price, or loses one because the first spray day moved.
- **A quantity decision's retry key** stays used for good: it cannot save another billing choice, so a late retry gets its own first result.
- **The preview is faster** when many fields have a different split saved on the job (30 fields that all differ: about 4 seconds before, 0.6 after).

Not changed: a quote's written-on date (the quotes side owns it), and what happens when a picked job split changes later (a question for Mason, in the contract). Proof: `scripts/smoke/prove-field-billing-before-invoices-real-schema.mjs`, 194 cases passing on a disposable database. Not verified: any screen, staging or production; no live apply was made.
