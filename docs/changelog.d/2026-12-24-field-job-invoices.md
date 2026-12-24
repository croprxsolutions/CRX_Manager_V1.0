## 2026-12-24 - Field job billing: making the invoices, and sending them back

New migration `20270503030000_field_job_invoices.sql` (not applied anywhere live). Database only: there is no button yet. **Field billing stays off**: with no start date set, no field job can be invoiced.

- **Make invoices.** From a closed, ready field job, the office makes one unposted invoice per payer in one step, for exactly what the preview showed. If anything changed since, or any part fails, nothing is made. Pressing twice, or two people pressing at once, makes one set.
- **Below cost.** An admin or a sales rep may bill a field job below cost with a typed reason, logged under their name. A rep is told the price is below cost, never the cost, and first saves the job screen's price as this job's price. Everywhere else below cost still needs an admin.
- **Send back.** An unposted set can be cancelled as a whole with a reason, and the job is ready to bill again. The activity feed says who sent which invoices back; the reason stays on the job's own record. A set that is posted, or has a payment, prepay, credit or write-off on it, is refused. Commissions are cancelled with it, and a job that had no commission split of its own has none again. Someone in the split who has left or was renamed since does not stop it. No stock moves when invoices are made or sent back.
- **After billing.** The job can show "Usage changed" (each payer's difference, also when only the first spray day moved) and "Invoice edited". No invoice changes by itself.
- **If one payer's invoice is voided or deleted,** the job says which payer and what amount (the invoice's last total) are no longer billed. After a delete the others can still be posted; after a void they are sent back and billed again.
- **Send back is the way back.** Tank-stock jobs go back through Send back; the older "return to scheduling" says so. It is unchanged for every other job.
- **Saving notes.** Saving a tank-stock job's invoice without changing a line (a note, a date) leaves its lines, cents, cost and commissions exactly as billed, also for a rep who billed below cost with a reason. Changing a line works as before, and there a price below cost still needs an admin; a changed service charge alone moves nobody's commission.
- **Invoice date.** A tank-stock job's invoice cannot be given a date after today. A deleted one that is still open on someone's screen cannot be saved.
- **Application cost.** When a payer's application comes to nothing, the cost of their acres is not put on another payer's invoice.
- **Fields on an invoice.** Each payer's invoice, and the preview, names only the fields that payer is billed for.
- **Start date.** Only an admin sets it, it cannot change once a job has been billed, and a change made from an out-of-date screen is refused.

For every other job and invoice, today's invoice, posting, payment and commission routes are unchanged. Proof: `scripts/smoke/prove-field-job-invoices-real-schema.mjs` on a disposable database. Not verified: any screen, staging or production; no live apply was made.
