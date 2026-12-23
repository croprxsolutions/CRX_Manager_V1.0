## 2026-12-23 - Field job billing: the math and the preview (database, no invoices yet)

New migration `20270502150000_field_billing_preview.sql` (not applied anywhere live). For a closed field job that takes stock by tank, the database can now work out what each payer would be billed: the job's rate x the acres sprayed, one price per product, rounded once and split so every payer's lines add up to the cent. It creates no invoice; making invoices is the next step and needs Mason's go.

- **Price:** the job screen's price. If the customer had a quote at another price (sent or not) on the first spray day, billing waits until the office picks one. A blank or $0 job price uses the list price of the first spray day. The office is also asked when a job or quote price comes to a fraction of a cent per stock unit, or when the job's customer was changed after spraying.
- **Who pays:** Field Setup's split on the day each pass was sprayed, unless the office picks the split saved on the job.
- **Office picks** (price, service rate, job split) are kept with who and when, and drop out when what they were made against changes. A typed amount and any $0 need a reason (500 characters at most). A $0 price is for the quantity the office saw; a new quantity asks again. A clicked price is recorded as the one clicked; an amount typed instead always needs a reason.
- **Below cost:** the preview marks the line. A job screen price is marked for a sales rep only once the office has saved it as this job's price. The cost itself is sent only to an admin.
- **2.5's ready-to-bill check** now also names: a price to pick, a changed stock unit, a missing catalog cost, a $0 service rate, and a field with no payer. A customer-supplied amount that is unknown, or was recorded in another stock unit, is named beside them. Its $0 button saves an ordinary $0 price pick.

Proof: `node scripts/smoke/prove-field-billing-preview-real-schema.mjs`, 73 cases on a disposable database built from the production baseline and every earlier migration; expected cents are `docs/plans/field-application/SCENARIOS.md`. Not verified: any screen, staging or production; no live apply was made.
