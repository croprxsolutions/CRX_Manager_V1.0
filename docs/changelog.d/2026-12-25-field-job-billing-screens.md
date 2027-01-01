## 2026-12-25 — Field job billing: the screens

The screens for `20270505120000_field_job_invoices`. No migration. Nothing can be billed until an admin sets the start date.

**Job page, Billing part** (tank-stock jobs, once closed; also behind a Billing button at the top):
- what the job still needs, by product or field name, each with the control that answers it;
- the lines, where each price came from, and each payer's fields, acres, lines and total;
- where the job's split differs from Field Setup, each payer's dollars both ways;
- Make invoices: one confirmation with every payer and total. After a lost answer it, and Send back, can only
  send the same request again;
- after billing: the invoices with status, name and link, who can post or send them back and why not, Send back with a reason,
  what changed since billing, and the sets billed before.

**Elsewhere**
- Invoice page, tank-stock job: Post follows the database's answer about the whole set. It links to the job's billing, and Transfer
  to Scheduling is gone there.
- Field Invoices, Unbilled tab: a tank-stock job has Open billing instead of Create Invoice. One first sprayed
  before the start date says "Before CRX billing", and one never sprayed "Nothing was sprayed"; neither offers billing. Someone without the Jobs page
  reads "Billed on the Jobs page".
  A job's figures there are headed "Planned acres" and "Planned $", as they come from the job's plan; a blend ticket's acres are its own total.
- Settings, Billing (admin): the field billing start date.
- "No charge" replaces "Confirmed free of charge".
- The job page no longer reloads by itself after Close, End unsprayed or a finished correction: it takes over what that write answered, and shows a
  reload bar when the job was changed somewhere else. The notice after spraying is not sent from a page whose job has moved.

Every answer the database gives has plain words. One the screen does not know shows a plain line and is reported to Sentry.

Tests: `fieldJobBillingModel.test.ts`, `FieldJobBilling.test.tsx`, `FieldJobBilledSet.test.tsx`, `FieldJobBillingPanel.test.tsx`, `FieldBillingStartDate.test.tsx`,
`InvoiceDetail.test.tsx`, `UnbilledApplicationsPanel.test.tsx`; local browser walks `scripts/local-app/e2e/field-job-billing.spec.ts`
and `field-usage-review.spec.ts` as admin and sales rep. Not walked on staging.
