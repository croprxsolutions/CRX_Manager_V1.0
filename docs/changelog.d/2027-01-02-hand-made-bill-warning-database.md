## 2027-01-02 - Finding a hand-made field invoice and a job that bill the same work (database step)

- A field invoice typed by hand is not tied to a job, so the job could be billed again with no warning. Two new read-only lookups find such pairs: one for a job about to be billed, one for an invoice being typed.
- They compare the field and the dates, and allow a longer gap when a product is shared. They change nothing and stop nothing.
- Database change `20270510150000`, not applied yet. The screens that show the warning follow in their own change. Contract: `docs/plans/2027-01-02-hand-made-field-invoice-warning-CONTRACT.md`. Proof: `scripts/smoke/prove-hand-made-bill-warning-real-schema.mjs`, invented data only.
