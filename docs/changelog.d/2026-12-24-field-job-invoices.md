## 2026-12-24 - Field job billing: making the invoices, and sending them back

New migration `20270503010000_field_job_invoices.sql` (not applied anywhere live). Database only: there is no button yet. **Field billing stays off**: with no start date set, no field job can be invoiced.

- **Make invoices.** From a closed, ready field job, the office makes one unposted invoice per payer in one step, for exactly what the preview showed. If anything changed since, or any part fails, nothing is made. Pressing twice, or two people pressing at once, makes one set.
- **Below cost.** An admin or a sales rep may bill a field job below cost with a typed reason, logged under their name. A rep is told the price is below cost, never the cost, and first saves the job screen's price as this job's price. Everywhere else below cost still needs an admin.
- **Send back.** An unposted set can be cancelled as a whole with a reason, and the job is ready to bill again. A set that is posted, or has a payment, prepay, credit or write-off on it, is refused. Commissions are cancelled with it. No stock moves when invoices are made or sent back.
- **After billing.** The job can show "Usage changed" (each payer's difference, also when only the first spray day moved) and "Invoice edited". No invoice changes by itself.
- **Start date.** Only an admin sets it, and it cannot change once a job has been billed.

Existing invoice, posting, payment and commission routes are unchanged. Proof: `scripts/smoke/prove-field-job-invoices-real-schema.mjs` on a disposable database. Not verified: any screen, staging or production; no live apply was made.
